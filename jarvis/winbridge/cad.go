package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// cadSession is one `cadcraft-cli mcp` child (headless drawing session) speaking MCP over stdio.
type cadSession struct {
	job      string
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	writeMu  sync.Mutex
	callMu   sync.Mutex // one tool call at a time: the drawing is shared state
	nextID   atomic.Int64
	pendMu   sync.Mutex
	pending  map[int64]chan []byte
	done     chan struct{}
	dead     atomic.Bool
	started  time.Time
	lastUsed atomic.Int64 // unix seconds
	stderr   *os.File
}

func startCad(cfg config, job, dir string) (*cadSession, error) {
	cmd := exec.Command(cfg.CadcraftCLI, "mcp")
	cmd.Dir = dir
	hideWindow(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	errLog, _ := os.OpenFile(filepath.Join(cfg.LogDir, "cadcraft-"+job+".stderr.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if errLog != nil {
		cmd.Stderr = errLog
	}
	if err := cmd.Start(); err != nil {
		if errLog != nil {
			errLog.Close()
		}
		return nil, fmt.Errorf("start CADCraft: %w", err)
	}
	s := &cadSession{job: job, cmd: cmd, stdin: stdin, pending: map[int64]chan []byte{}, done: make(chan struct{}), started: time.Now(), stderr: errLog}
	s.touch()
	go s.readLoop(bufio.NewReaderSize(stdout, 1<<20))
	go func() { _ = cmd.Wait() }()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, err = s.request(ctx, "initialize", map[string]any{
		"protocolVersion": "2025-06-18",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]any{"name": "urj-winbridge", "version": version},
	})
	if err != nil {
		s.kill()
		return nil, fmt.Errorf("CADCraft MCP initialize: %w", err)
	}
	s.notify("notifications/initialized")
	return s, nil
}

func (s *cadSession) touch()      { s.lastUsed.Store(time.Now().Unix()) }
func (s *cadSession) alive() bool { return !s.dead.Load() }

func (s *cadSession) kill() {
	if s.dead.Swap(true) {
		return
	}
	_ = s.stdin.Close()
	if s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
	}
	if s.stderr != nil {
		_ = s.stderr.Close()
	}
}

func (s *cadSession) readLoop(r *bufio.Reader) {
	defer func() {
		s.dead.Store(true)
		close(s.done)
	}()
	for {
		line, err := r.ReadBytes('\n')
		if t := bytes.TrimSpace(line); len(t) > 0 {
			var head struct {
				ID     json.RawMessage `json:"id"`
				Method string          `json:"method"`
			}
			if json.Unmarshal(t, &head) == nil && head.Method == "" && len(head.ID) > 0 {
				if id, perr := strconv.ParseInt(string(head.ID), 10, 64); perr == nil {
					s.pendMu.Lock()
					ch := s.pending[id]
					delete(s.pending, id)
					s.pendMu.Unlock()
					if ch != nil {
						ch <- t
					}
				}
			}
		}
		if err != nil {
			return
		}
	}
}

func (s *cadSession) write(msg map[string]any) error {
	raw, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err = s.stdin.Write(append(raw, '\n'))
	return err
}

func (s *cadSession) notify(method string) {
	_ = s.write(map[string]any{"jsonrpc": "2.0", "method": method})
}

// request sends one JSON-RPC request and waits for its result. A timeout kills the session,
// because the child's drawing state is unknown afterwards.
func (s *cadSession) request(ctx context.Context, method string, params any) (json.RawMessage, error) {
	if !s.alive() {
		return nil, errors.New("CADCraft session ended")
	}
	id := s.nextID.Add(1)
	ch := make(chan []byte, 1)
	s.pendMu.Lock()
	s.pending[id] = ch
	s.pendMu.Unlock()
	if err := s.write(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
		s.kill()
		return nil, fmt.Errorf("write to CADCraft: %w", err)
	}
	select {
	case line := <-ch:
		var resp struct {
			Result json.RawMessage `json:"result"`
			Error  *rpcErr         `json:"error"`
		}
		if err := json.Unmarshal(line, &resp); err != nil {
			return nil, fmt.Errorf("CADCraft answer: %w", err)
		}
		if resp.Error != nil {
			return nil, fmt.Errorf("CADCraft error %d: %s", resp.Error.Code, resp.Error.Message)
		}
		return resp.Result, nil
	case <-s.done:
		return nil, errors.New("CADCraft session ended while working; it restarts empty on the next call")
	case <-ctx.Done():
		s.kill()
		return nil, errors.New("CADCraft did not answer in time; the session was stopped and restarts empty on the next call")
	}
}

func (s *cadSession) callTool(ctx context.Context, name string, args map[string]any) (map[string]any, error) {
	s.callMu.Lock()
	defer s.callMu.Unlock()
	s.touch()
	raw, err := s.request(ctx, "tools/call", map[string]any{"name": name, "arguments": args})
	s.touch()
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("CADCraft result: %w", err)
	}
	return out, nil
}

// cadPool keeps one session per job and the CADCraft tool catalog.
type cadPool struct {
	cfg      config
	mu       sync.Mutex
	sessions map[string]*cadSession
	catMu    sync.Mutex
	catalog  []map[string]any
}

func newCadPool(cfg config) *cadPool {
	return &cadPool{cfg: cfg, sessions: map[string]*cadSession{}}
}

func (p *cadPool) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for _, s := range p.sessions {
		if s.alive() {
			n++
		}
	}
	return n
}

// session returns the job's running session, starting one when there is none. fresh reports a
// new (empty) drawing session.
func (p *cadPool) session(job, dir string) (s *cadSession, fresh bool, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if cur, ok := p.sessions[job]; ok && cur.alive() {
		return cur, false, nil
	}
	s, err = startCad(p.cfg, job, dir)
	if err != nil {
		return nil, false, err
	}
	p.sessions[job] = s
	return s, true, nil
}

func (p *cadPool) stop(job string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	s, ok := p.sessions[job]
	if ok {
		s.kill()
		delete(p.sessions, job)
	}
	return ok
}

func (p *cadPool) reaper() {
	for range time.Tick(time.Minute) {
		limit := time.Now().Add(-time.Duration(p.cfg.IdleMinutes) * time.Minute).Unix()
		p.mu.Lock()
		for job, s := range p.sessions {
			if !s.alive() || s.lastUsed.Load() < limit {
				s.kill()
				delete(p.sessions, job)
			}
		}
		p.mu.Unlock()
	}
}

// tools returns CADCraft's own tool list, read once from a scratch session.
func (p *cadPool) tools() ([]map[string]any, error) {
	p.catMu.Lock()
	defer p.catMu.Unlock()
	if p.catalog != nil {
		return p.catalog, nil
	}
	dir := filepath.Join(p.cfg.WorkRoot, "_catalog")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	s, err := startCad(p.cfg, "_catalog", dir)
	if err != nil {
		return nil, err
	}
	defer s.kill()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	raw, err := s.request(ctx, "tools/list", map[string]any{})
	if err != nil {
		return nil, err
	}
	var list struct {
		Tools []map[string]any `json:"tools"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, err
	}
	p.catalog = list.Tools
	return p.catalog, nil
}

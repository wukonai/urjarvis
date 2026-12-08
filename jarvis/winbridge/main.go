// urj-winbridge: lets URJARVIS bots on the Linux Bot server work on a Windows CAD workstation.
//
// It serves MCP (streamable HTTP, JSON responses, stateless) on two endpoints:
//   - /mcp         full: CADCraft drawing sessions per job, job folders, PowerShell, screenshots
//   - /mcp-review  read-only: job list, manifests, file inspection/rendering, one-time download links
//
// and GET /dl/<token> for those links, GET /healthz without auth. Everything stays under the
// configured work root (C:\URJ\work by default). It runs as the logged-on desktop user, so screen
// tools see the real desktop and apps it starts open there.
package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const version = "0.1.0"

const (
	scopeFull   = "full"
	scopeReview = "review"
)

type config struct {
	Listen      string `json:"listen"`       // ":8765"
	PublicBase  string `json:"public_base"`  // e.g. "http://192.0.2.20:8765", used in download links
	FullToken   string `json:"full_token"`   // bearer token for /mcp
	ReviewToken string `json:"review_token"` // bearer token for /mcp-review
	CadcraftCLI string `json:"cadcraft_cli"` // path to cadcraft-cli.exe
	CadcraftApp string `json:"cadcraft_app"` // path to cadcraft.exe (desktop app), optional
	WorkRoot    string `json:"work_root"`    // C:\URJ\work
	LogDir      string `json:"log_dir"`      // C:\URJ\logs
	IdleMinutes int    `json:"idle_minutes"` // stop a job's CADCraft session after this idle time
}

type server struct {
	cfg     config
	started time.Time
	cad     *cadPool
	links   *linkStore
	logMu   sync.Mutex
}

func loadConfig(path string) (config, error) {
	var cfg config
	raw, err := os.ReadFile(path)
	if err != nil {
		return cfg, err
	}
	if err := json.Unmarshal(bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf")), &cfg); err != nil {
		return cfg, fmt.Errorf("%s: %w", path, err)
	}
	if cfg.Listen == "" {
		cfg.Listen = ":8765"
	}
	if cfg.WorkRoot == "" {
		cfg.WorkRoot = `C:\URJ\work`
	}
	if cfg.LogDir == "" {
		cfg.LogDir = `C:\URJ\logs`
	}
	if cfg.IdleMinutes <= 0 {
		cfg.IdleMinutes = 240
	}
	if len(cfg.FullToken) < 32 || len(cfg.ReviewToken) < 32 || cfg.FullToken == cfg.ReviewToken {
		return cfg, errors.New("full_token and review_token must be different and at least 32 characters")
	}
	if cfg.CadcraftCLI == "" {
		return cfg, errors.New("cadcraft_cli is required")
	}
	return cfg, nil
}

func main() {
	cfgPath := flag.String("config", `C:\URJ\winbridge\config.json`, "config file")
	flag.Parse()
	cfg, err := loadConfig(*cfgPath)
	if err != nil {
		log.Fatal(err)
	}
	for _, d := range []string{cfg.WorkRoot, cfg.LogDir, filepath.Join(cfg.LogDir, "shots")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			log.Fatal(err)
		}
	}
	s := &server{cfg: cfg, started: time.Now(), cad: newCadPool(cfg), links: newLinkStore()}
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", s.health)
	mux.HandleFunc("/mcp", s.mcpHandler(scopeFull))
	mux.HandleFunc("/mcp-review", s.mcpHandler(scopeReview))
	mux.HandleFunc("/dl/", s.download)
	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           mux,
		ReadHeaderTimeout: 15 * time.Second,
		ReadTimeout:       2 * time.Minute,
		WriteTimeout:      40 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}
	go s.cad.reaper()
	go s.links.reaper()
	s.logEvent(map[string]any{"event": "start", "version": version, "listen": cfg.Listen, "pid": os.Getpid()})
	log.Fatal(srv.ListenAndServe())
}

// logEvent appends one JSON line to the day's log, the audit trail and metrics source.
func (s *server) logEvent(ev map[string]any) {
	ev["ts"] = time.Now().Format(time.RFC3339Nano)
	line, err := json.Marshal(ev)
	if err != nil {
		return
	}
	s.logMu.Lock()
	defer s.logMu.Unlock()
	name := filepath.Join(s.cfg.LogDir, "winbridge-"+time.Now().Format("20060102")+".jsonl")
	f, err := os.OpenFile(name, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(line, '\n'))
}

func (s *server) health(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":       true,
		"version":  version,
		"uptime_s": int(time.Since(s.started).Seconds()),
		"sessions": s.cad.count(),
	})
}

func (s *server) authorized(r *http.Request, scope string) bool {
	want := s.cfg.FullToken
	if scope == scopeReview {
		want = s.cfg.ReviewToken
	}
	auth := r.Header.Get("Authorization")
	if len(auth) < 7 || !strings.EqualFold(auth[:7], "bearer ") {
		return false
	}
	got := strings.TrimSpace(auth[7:])
	return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// ---- JSON-RPC / MCP ----

type rpcReq struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcErr struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResp struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcErr         `json:"error,omitempty"`
}

// paramError becomes a JSON-RPC -32602; any other tool error is a result with isError.
type paramError struct{ msg string }

func (e *paramError) Error() string { return e.msg }

func badParam(format string, a ...any) error { return &paramError{fmt.Sprintf(format, a...)} }

func (s *server) mcpHandler(scope string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.authorized(r, scope) {
			s.logEvent(map[string]any{"event": "unauthorized", "scope": scope, "remote": r.RemoteAddr})
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		switch r.Method {
		case http.MethodPost:
		case http.MethodDelete:
			w.WriteHeader(http.StatusOK)
			return
		default:
			// No server-initiated stream: this server only answers requests.
			w.Header().Set("Allow", "POST, DELETE")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<20))
		if err != nil {
			http.Error(w, "request too large", http.StatusRequestEntityTooLarge)
			return
		}
		trimmed := bytes.TrimSpace(body)
		batch := len(trimmed) > 0 && trimmed[0] == '['
		var msgs []json.RawMessage
		if batch {
			if err := json.Unmarshal(trimmed, &msgs); err != nil {
				writeJSON(w, rpcResp{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcErr{-32700, "parse error"}})
				return
			}
		} else {
			msgs = []json.RawMessage{trimmed}
		}
		var out []rpcResp
		for _, m := range msgs {
			var req rpcReq
			if err := json.Unmarshal(m, &req); err != nil {
				out = append(out, rpcResp{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcErr{-32700, "parse error"}})
				continue
			}
			if req.Method == "" || len(req.ID) == 0 || string(req.ID) == "null" {
				continue // a notification or a client response: nothing to answer
			}
			out = append(out, s.dispatch(r.Context(), scope, req))
		}
		if len(out) == 0 {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		if batch {
			writeJSON(w, out)
		} else {
			writeJSON(w, out[0])
		}
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func (s *server) dispatch(ctx context.Context, scope string, req rpcReq) rpcResp {
	resp := rpcResp{JSONRPC: "2.0", ID: req.ID}
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &p)
		pv := "2025-06-18"
		switch p.ProtocolVersion {
		case "2025-06-18", "2025-03-26", "2024-11-05":
			pv = p.ProtocolVersion
		}
		resp.Result = map[string]any{
			"protocolVersion": pv,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": "urj-winbridge-" + scope, "version": version},
			"instructions":    instructionsFor(scope),
		}
	case "ping":
		resp.Result = map[string]any{}
	case "tools/list":
		resp.Result = map[string]any{"tools": s.toolList(scope)}
	case "resources/list":
		resp.Result = map[string]any{"resources": []any{}}
	case "prompts/list":
		resp.Result = map[string]any{"prompts": []any{}}
	case "tools/call":
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil || p.Name == "" {
			resp.Error = &rpcErr{-32602, "invalid params"}
			return resp
		}
		if p.Arguments == nil {
			p.Arguments = map[string]any{}
		}
		start := time.Now()
		job, _ := p.Arguments["job"].(string)
		res, err := s.callTool(ctx, scope, p.Name, p.Arguments)
		ev := map[string]any{"event": "tool", "scope": scope, "tool": p.Name, "job": job, "ms": time.Since(start).Milliseconds()}
		var pe *paramError
		switch {
		case errors.As(err, &pe):
			resp.Error = &rpcErr{-32602, pe.Error()}
			ev["ok"], ev["error"] = false, pe.Error()
		case err != nil:
			resp.Result = toolError(err.Error())
			ev["ok"], ev["error"] = false, err.Error()
		default:
			resp.Result = res
			isErr, _ := res["isError"].(bool)
			ev["ok"] = !isErr
		}
		s.logEvent(ev)
	default:
		resp.Error = &rpcErr{-32601, "method not found: " + req.Method}
	}
	return resp
}

func toolText(text string) map[string]any {
	return map[string]any{"content": []any{map[string]any{"type": "text", "text": text}}}
}

func toolJSON(v any) map[string]any {
	raw, _ := json.MarshalIndent(v, "", "  ")
	return toolText(string(raw))
}

func toolError(text string) map[string]any {
	r := toolText(text)
	r["isError"] = true
	return r
}

func instructionsFor(scope string) string {
	if scope == scopeReview {
		return "Read-only view of the Windows CAD workstation's jobs. jobs_list and job_manifest show what was " +
			"published; review_inspect and review_render check a file; job_file_link gives a one-time HTTP URL " +
			"(valid 30 minutes) to download a file with curl on your own computer."
	}
	return "Windows CAD workstation (CADCraft 0.20.1, headless). Work in a job: job_open {job} creates the job " +
		"folder and its own CADCraft session. Then cad_new_drawing {metric:true}, draw with cad_command_line " +
		"(AutoCAD-style commands such as `rectang 0,0 100,60`, `circle 10,10 4`, `dimlinear 0,0 100,0 50,-8`) " +
		"or cad_execute, check with cad_inspect_drawing / cad_query_entities, look with cad_render, and save " +
		"with cad_save {path:\"name.dxf\"} (also .dwg, .pdf, .png, .svg). Paths are relative to the job folder. " +
		"Save after each finished drawing: an idle or failed session restarts empty. Finish with job_publish " +
		"{job, summary}. win_* tools run on the Windows desktop itself (PowerShell, screenshots, starting apps)."
}

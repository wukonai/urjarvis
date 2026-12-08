package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

var jobRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// Files a CADCraft save may write; anything else is refused.
var saveExt = map[string]bool{".dxf": true, ".dwg": true, ".pdf": true, ".png": true, ".svg": true}

func str(args map[string]any, key string) string {
	v, _ := args[key].(string)
	return strings.TrimSpace(v)
}

func num(args map[string]any, key string, def, lo, hi float64) float64 {
	v, ok := args[key].(float64)
	if !ok {
		return def
	}
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func (s *server) jobDir(job string) (string, error) {
	if !jobRe.MatchString(job) || strings.Contains(job, "..") || strings.HasPrefix(job, "_") {
		return "", badParam("job must be 1-64 letters, digits, '.', '_' or '-', starting with a letter or digit")
	}
	return filepath.Join(s.cfg.WorkRoot, job), nil
}

func (s *server) openJobDir(job string) (string, error) {
	dir, err := s.jobDir(job)
	if err != nil {
		return "", err
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return "", fmt.Errorf("job %q is not open; call job_open first", job)
	}
	return dir, nil
}

// resolveIn turns a path relative to dir into an absolute one that stays inside dir.
func resolveIn(dir, rel string) (string, error) {
	rel = strings.TrimSpace(rel)
	if rel == "" {
		return "", badParam("path is required")
	}
	if filepath.IsAbs(rel) || filepath.VolumeName(rel) != "" || strings.HasPrefix(rel, `\`) || strings.HasPrefix(rel, "/") {
		return "", badParam("path must be relative to the job folder, like \"plate.dxf\"")
	}
	p := filepath.Clean(filepath.Join(dir, rel))
	r, err := filepath.Rel(dir, p)
	if err != nil || r == "." || r == ".." || strings.HasPrefix(r, ".."+string(filepath.Separator)) {
		return "", badParam("path must stay inside the job folder")
	}
	return p, nil
}

// ---- tool catalog ----

func schema(props map[string]any, required ...string) map[string]any {
	sch := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		sch["required"] = required
	}
	return sch
}

func prop(typ, desc string) map[string]any { return map[string]any{"type": typ, "description": desc} }

var jobProp = prop("string", "Job id, e.g. \"plate-2026-11-25-01\" (letters, digits, '.', '_', '-').")

func tool(name, desc string, sch map[string]any) map[string]any {
	return map[string]any{"name": name, "description": desc, "inputSchema": sch}
}

func reviewTools() []map[string]any {
	fileProp := prop("string", "File name inside the job folder, e.g. \"plate.dxf\".")
	return []map[string]any{
		tool("jobs_list", "List jobs on the Windows CAD workstation, newest first, with status (open/published), title and file count.",
			schema(map[string]any{"status": prop("string", "Optional filter: open or published.")})),
		tool("job_manifest", "The published manifest of a job: summary, files with size and SHA-256, CADCraft version.",
			schema(map[string]any{"job": jobProp}, "job")),
		tool("job_files", "Files in a job folder with size, modification time and SHA-256.",
			schema(map[string]any{"job": jobProp}, "job")),
		tool("job_file_link", "A one-time HTTP URL (30 minutes, up to 5 downloads) for a job file, to fetch it with curl on your own computer.",
			schema(map[string]any{"job": jobProp, "file": fileProp}, "job", "file")),
		tool("review_inspect", "Read a DXF/DWG in the job folder with the CADCraft CLI (`info`): entity counts, layers, extents, units, read notes.",
			schema(map[string]any{"job": jobProp, "file": fileProp}, "job", "file")),
		tool("review_render", "Render a DXF/DWG in the job folder to a PNG image (white background) to look at it.",
			schema(map[string]any{"job": jobProp, "file": fileProp}, "job", "file")),
	}
}

func fullOnlyTools() []map[string]any {
	return []map[string]any{
		tool("job_open", "Create or reopen a job folder on the Windows CAD workstation and start its own headless CADCraft session (empty drawing). Call this first.",
			schema(map[string]any{"job": jobProp, "title": prop("string", "Short description of the job.")}, "job")),
		tool("job_publish", "Finish a job: write manifest.json with every file's size and SHA-256 and your summary, and mark the job published.",
			schema(map[string]any{"job": jobProp, "summary": prop("string", "What was drawn and checked, in a few lines.")}, "job", "summary")),
		tool("job_close", "Stop the job's CADCraft session (unsaved changes are lost). Files stay.",
			schema(map[string]any{"job": jobProp}, "job")),
		tool("win_powershell", "Run a PowerShell script on the Windows workstation as the desktop user (UTF-8 output, working folder C:\\URJ\\work). Returns exit code and output (last 32 KB).",
			schema(map[string]any{"script": prop("string", "PowerShell code."), "timeout_seconds": prop("number", "1-1800, default 120.")}, "script")),
		tool("win_screenshot", "Capture the Windows desktop as a PNG image.",
			schema(map[string]any{"max_width": prop("number", "Scale down to this width, 320-2560, default 1280.")})),
		tool("win_start_app", "Start a program on the Windows desktop without waiting for it (for example the CADCraft desktop app).",
			schema(map[string]any{"path": prop("string", "Full path of the program."), "args": map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Arguments."}}, "path")),
		tool("win_system_info", "The workstation's host name, user, uptime, free disk space, CADCraft and gateway versions, and active CAD sessions.",
			schema(map[string]any{})),
	}
}

// cadTools exposes CADCraft's own MCP tools as cad_<name>, each with a required job argument.
func (s *server) cadTools() []map[string]any {
	catalog, err := s.cad.tools()
	if err != nil {
		s.logEvent(map[string]any{"event": "catalog_error", "error": err.Error()})
		return nil
	}
	var out []map[string]any
	for _, t := range catalog {
		name, _ := t["name"].(string)
		if name == "" || name == "screenshot" || strings.HasPrefix(name, "ui_") {
			continue
		}
		desc, _ := t["description"].(string)
		sch := map[string]any{"type": "object", "properties": map[string]any{}}
		if in, ok := t["inputSchema"].(map[string]any); ok {
			raw, _ := json.Marshal(in)
			_ = json.Unmarshal(raw, &sch)
		}
		props, _ := sch["properties"].(map[string]any)
		if props == nil {
			props = map[string]any{}
			sch["properties"] = props
		}
		props["job"] = jobProp
		req := []any{"job"}
		if old, ok := sch["required"].([]any); ok {
			req = append(req, old...)
		}
		sch["required"] = req
		if name == "open" || name == "save" {
			props["path"] = prop("string", "File path relative to the job folder, e.g. \"plate.dxf\" (save also exports .dwg, .pdf, .png, .svg).")
		}
		out = append(out, tool("cad_"+name, desc+" [Windows CAD workstation, job session]", sch))
	}
	return out
}

func (s *server) toolList(scope string) []map[string]any {
	if scope == scopeReview {
		return reviewTools()
	}
	out := append(fullOnlyTools(), s.cadTools()...)
	return append(out, reviewTools()...)
}

// ---- tool calls ----

func (s *server) callTool(ctx context.Context, scope, name string, args map[string]any) (map[string]any, error) {
	if scope == scopeReview {
		allowed := false
		for _, t := range reviewTools() {
			if t["name"] == name {
				allowed = true
			}
		}
		if !allowed {
			return nil, badParam("unknown tool %q", name)
		}
	}
	switch name {
	case "jobs_list":
		return s.jobsList(str(args, "status"))
	case "job_manifest":
		dir, err := s.openJobDir(str(args, "job"))
		if err != nil {
			return nil, err
		}
		raw, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
		if err != nil {
			return nil, errors.New("the job is not published yet (no manifest.json)")
		}
		return toolText(string(raw)), nil
	case "job_files":
		dir, err := s.openJobDir(str(args, "job"))
		if err != nil {
			return nil, err
		}
		files, err := listFiles(dir)
		if err != nil {
			return nil, err
		}
		return toolJSON(map[string]any{"job": str(args, "job"), "folder": dir, "files": files}), nil
	case "job_file_link":
		return s.fileLink(str(args, "job"), str(args, "file"))
	case "review_inspect":
		return s.reviewInspect(ctx, str(args, "job"), str(args, "file"))
	case "review_render":
		return s.reviewRender(ctx, str(args, "job"), str(args, "file"))
	case "job_open":
		return s.jobOpen(str(args, "job"), str(args, "title"))
	case "job_publish":
		return s.jobPublish(str(args, "job"), str(args, "summary"))
	case "job_close":
		if _, err := s.jobDir(str(args, "job")); err != nil {
			return nil, err
		}
		if s.cad.stop(str(args, "job")) {
			return toolText("CADCraft session stopped; the job's files stay."), nil
		}
		return toolText("No CADCraft session was running for this job."), nil
	case "win_powershell":
		return s.winPowerShell(ctx, str(args, "script"), num(args, "timeout_seconds", 120, 1, 1800))
	case "win_screenshot":
		return s.winScreenshot(ctx, int(num(args, "max_width", 1280, 320, 2560)))
	case "win_start_app":
		return s.winStartApp(args)
	case "win_system_info":
		return s.winSystemInfo(ctx)
	}
	if strings.HasPrefix(name, "cad_") {
		return s.cadCall(ctx, strings.TrimPrefix(name, "cad_"), args)
	}
	return nil, badParam("unknown tool %q", name)
}

func (s *server) cadCall(ctx context.Context, name string, args map[string]any) (map[string]any, error) {
	job := str(args, "job")
	dir, err := s.openJobDir(job)
	if err != nil {
		return nil, err
	}
	known := false
	if catalog, err := s.cad.tools(); err == nil {
		for _, t := range catalog {
			if t["name"] == name {
				known = true
			}
		}
	}
	if !known {
		return nil, badParam("unknown tool %q", "cad_"+name)
	}
	inner := map[string]any{}
	for k, v := range args {
		if k != "job" {
			inner[k] = v
		}
	}
	switch name {
	case "open":
		p, err := resolveIn(dir, str(args, "path"))
		if err != nil {
			return nil, err
		}
		inner["path"] = p
	case "save":
		if str(args, "path") != "" {
			p, err := resolveIn(dir, str(args, "path"))
			if err != nil {
				return nil, err
			}
			if !saveExt[strings.ToLower(filepath.Ext(p))] {
				return nil, badParam("save to .dxf, .dwg, .pdf, .png or .svg")
			}
			inner["path"] = p
		}
	}
	sess, fresh, err := s.cad.session(job, dir)
	if err != nil {
		return nil, err
	}
	timeout := 3 * time.Minute
	if name == "script" {
		timeout = 10 * time.Minute
	}
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	res, err := sess.callTool(cctx, name, inner)
	if err != nil {
		return nil, err
	}
	if fresh && name != "new_drawing" && name != "open" {
		note := map[string]any{"type": "text", "text": "Note: this job's CADCraft session was (re)started for this call, so it began from an empty drawing. Reopen your saved file with cad_open if you were continuing earlier work."}
		if content, ok := res["content"].([]any); ok {
			res["content"] = append([]any{note}, content...)
		}
	}
	return res, nil
}

type jobInfo struct {
	Job         string `json:"job"`
	Title       string `json:"title"`
	Status      string `json:"status"`
	Created     string `json:"created"`
	PublishedAt string `json:"published_at,omitempty"`
	Files       int    `json:"files,omitempty"`
}

func readJob(dir string) (jobInfo, error) {
	var j jobInfo
	raw, err := os.ReadFile(filepath.Join(dir, "job.json"))
	if err != nil {
		return j, err
	}
	err = json.Unmarshal(raw, &j)
	return j, err
}

func writeJob(dir string, j jobInfo) error {
	raw, _ := json.MarshalIndent(j, "", "  ")
	return os.WriteFile(filepath.Join(dir, "job.json"), raw, 0o644)
}

func (s *server) jobOpen(job, title string) (map[string]any, error) {
	dir, err := s.jobDir(job)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	j, err := readJob(dir)
	if err != nil {
		j = jobInfo{Job: job, Title: title, Status: "open", Created: time.Now().Format(time.RFC3339)}
	} else if title != "" {
		j.Title = title
	}
	if err := writeJob(dir, j); err != nil {
		return nil, err
	}
	_, fresh, err := s.cad.session(job, dir)
	if err != nil {
		return nil, err
	}
	files, _ := listFiles(dir)
	state := "running (drawing kept)"
	if fresh {
		state = "started (empty drawing)"
	}
	return toolJSON(map[string]any{"job": job, "title": j.Title, "status": j.Status, "folder": dir, "cad_session": state, "files": files}), nil
}

type fileInfo struct {
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	Modified string `json:"modified"`
	SHA256   string `json:"sha256,omitempty"`
}

func fileSHA(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

func listFiles(dir string) ([]fileInfo, error) {
	var out []fileInfo
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || len(out) >= 500 {
			return nil
		}
		st, err := d.Info()
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(dir, p)
		fi := fileInfo{Name: filepath.ToSlash(rel), Size: st.Size(), Modified: st.ModTime().Format(time.RFC3339)}
		if st.Size() <= 128<<20 {
			fi.SHA256 = fileSHA(p)
		}
		out = append(out, fi)
		return nil
	})
	sort.Slice(out, func(i, k int) bool { return out[i].Name < out[k].Name })
	return out, err
}

func (s *server) jobPublish(job, summary string) (map[string]any, error) {
	dir, err := s.openJobDir(job)
	if err != nil {
		return nil, err
	}
	if summary == "" {
		return nil, badParam("summary is required")
	}
	j, _ := readJob(dir)
	if j.Job == "" {
		j = jobInfo{Job: job, Created: time.Now().Format(time.RFC3339)}
	}
	files, err := listFiles(dir)
	if err != nil {
		return nil, err
	}
	var deliver []fileInfo
	for _, f := range files {
		// .bak: CADCraft keeps the previous version when a save replaces a file; not a deliverable.
		if f.Name != "job.json" && f.Name != "manifest.json" && !strings.HasSuffix(strings.ToLower(f.Name), ".bak") {
			deliver = append(deliver, f)
		}
	}
	if len(deliver) == 0 {
		return nil, errors.New("the job folder has no files to publish; save the drawings first")
	}
	host, _ := os.Hostname()
	now := time.Now().Format(time.RFC3339)
	manifest := map[string]any{
		"job": job, "title": j.Title, "summary": summary, "published_at": now, "host": host,
		"gateway_version": version, "cadcraft": s.cadcraftVersion(context.Background()), "files": deliver,
	}
	raw, _ := json.MarshalIndent(manifest, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), raw, 0o644); err != nil {
		return nil, err
	}
	j.Status, j.PublishedAt, j.Files = "published", now, len(deliver)
	_ = writeJob(dir, j)
	return toolText(string(raw)), nil
}

func (s *server) jobsList(status string) (map[string]any, error) {
	entries, err := os.ReadDir(s.cfg.WorkRoot)
	if err != nil {
		return nil, err
	}
	var jobs []jobInfo
	for _, e := range entries {
		if !e.IsDir() || strings.HasPrefix(e.Name(), "_") {
			continue
		}
		j, err := readJob(filepath.Join(s.cfg.WorkRoot, e.Name()))
		if err != nil {
			continue
		}
		if status != "" && j.Status != status {
			continue
		}
		jobs = append(jobs, j)
	}
	sort.Slice(jobs, func(i, k int) bool { return jobs[i].Created > jobs[k].Created })
	if len(jobs) > 200 {
		jobs = jobs[:200]
	}
	return toolJSON(map[string]any{"count": len(jobs), "jobs": jobs}), nil
}

func (s *server) reviewInspect(ctx context.Context, job, file string) (map[string]any, error) {
	dir, err := s.openJobDir(job)
	if err != nil {
		return nil, err
	}
	p, err := resolveIn(dir, file)
	if err != nil {
		return nil, err
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(cctx, s.cfg.CadcraftCLI, "info", p)
	cmd.Dir = dir
	hideWindow(cmd)
	out, err := cmd.CombinedOutput()
	text := tail(string(out), 30000)
	if err != nil {
		return toolError("cadcraft-cli info failed: " + err.Error() + "\n" + text), nil
	}
	return toolText(text), nil
}

func (s *server) reviewRender(ctx context.Context, job, file string) (map[string]any, error) {
	dir, err := s.openJobDir(job)
	if err != nil {
		return nil, err
	}
	p, err := resolveIn(dir, file)
	if err != nil {
		return nil, err
	}
	tmp := filepath.Join(s.cfg.LogDir, "shots", fmt.Sprintf("review-%d.png", time.Now().UnixNano()))
	defer os.Remove(tmp)
	cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(cctx, s.cfg.CadcraftCLI, "convert", p, tmp)
	cmd.Dir = dir
	hideWindow(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return toolError("cadcraft-cli convert failed: " + err.Error() + "\n" + tail(string(out), 4000)), nil
	}
	png, err := os.ReadFile(tmp)
	if err != nil {
		return nil, err
	}
	return map[string]any{"content": []any{
		map[string]any{"type": "text", "text": fmt.Sprintf("Rendered %s (%d bytes PNG).", file, len(png))},
		map[string]any{"type": "image", "mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(png)},
	}}, nil
}

func tail(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return "…(earlier output cut)…\n" + s[len(s)-n:]
}

// ---- one-time download links ----

type link struct {
	path    string
	name    string
	expires time.Time
	left    int
}

type linkStore struct {
	mu    sync.Mutex
	links map[string]*link
}

func newLinkStore() *linkStore { return &linkStore{links: map[string]*link{}} }

func (l *linkStore) reaper() {
	for range time.Tick(time.Minute) {
		l.mu.Lock()
		for k, v := range l.links {
			if time.Now().After(v.expires) || v.left <= 0 {
				delete(l.links, k)
			}
		}
		l.mu.Unlock()
	}
}

func (s *server) fileLink(job, file string) (map[string]any, error) {
	dir, err := s.openJobDir(job)
	if err != nil {
		return nil, err
	}
	p, err := resolveIn(dir, file)
	if err != nil {
		return nil, err
	}
	st, err := os.Stat(p)
	if err != nil || st.IsDir() {
		return nil, fmt.Errorf("no file %q in job %q", file, job)
	}
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	tok := hex.EncodeToString(b)
	exp := time.Now().Add(30 * time.Minute)
	s.links.mu.Lock()
	s.links.links[tok] = &link{path: p, name: filepath.Base(p), expires: exp, left: 5}
	s.links.mu.Unlock()
	base := strings.TrimRight(s.cfg.PublicBase, "/")
	return toolJSON(map[string]any{
		"url": base + "/dl/" + tok, "file": file, "size": st.Size(), "sha256": fileSHA(p),
		"expires_at": exp.Format(time.RFC3339), "downloads_left": 5,
		"hint": "curl -fsS -o <name> <url>, then check the SHA-256",
	}), nil
}

func (s *server) download(w http.ResponseWriter, r *http.Request) {
	tok := strings.TrimPrefix(r.URL.Path, "/dl/")
	s.links.mu.Lock()
	l, ok := s.links.links[tok]
	if ok && (time.Now().After(l.expires) || l.left <= 0) {
		delete(s.links.links, tok)
		ok = false
	}
	if ok {
		l.left--
	}
	s.links.mu.Unlock()
	if !ok {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(l.path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, _ := f.Stat()
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", l.name))
	s.logEvent(map[string]any{"event": "download", "file": l.path, "remote": r.RemoteAddr})
	http.ServeContent(w, r, l.name, st.ModTime(), f)
}

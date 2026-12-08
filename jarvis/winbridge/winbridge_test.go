package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	testFull   = "full-token-0123456789abcdef0123456789abcdef"
	testReview = "review-token-0123456789abcdef0123456789abcd"
)

func testServer(t *testing.T) (*server, *httptest.Server) {
	t.Helper()
	dir := t.TempDir()
	cfg := config{
		Listen: ":0", PublicBase: "http://example.invalid:8765", FullToken: testFull, ReviewToken: testReview,
		CadcraftCLI: filepath.Join(dir, "missing-cadcraft-cli.exe"), WorkRoot: filepath.Join(dir, "work"),
		LogDir: filepath.Join(dir, "logs"), IdleMinutes: 60,
	}
	for _, d := range []string{cfg.WorkRoot, cfg.LogDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	s := &server{cfg: cfg, started: time.Now(), cad: newCadPool(cfg), links: newLinkStore()}
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", s.health)
	mux.HandleFunc("/mcp", s.mcpHandler(scopeFull))
	mux.HandleFunc("/mcp-review", s.mcpHandler(scopeReview))
	mux.HandleFunc("/dl/", s.download)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)
	return s, ts
}

func post(t *testing.T, url, token, body string) (int, []byte) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, url, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, raw
}

func TestResolveInKeepsPathsInsideTheJobFolder(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "job")
	for _, ok := range []string{"plate.dxf", `sub\plate.dwg`, "sub/plate.pdf", "./plate.png"} {
		if _, err := resolveIn(dir, ok); err != nil {
			t.Errorf("resolveIn(%q) refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"", `..\escape.dxf`, "../escape.dxf", `sub\..\..\escape.dxf`, `C:\Windows\x.dxf`,
		`\Windows\x.dxf`, "/etc/passwd", `\\server\share\x.dxf`, ".", ".."} {
		if p, err := resolveIn(dir, bad); err == nil {
			t.Errorf("resolveIn(%q) = %q, want refusal", bad, p)
		}
	}
}

func TestJobIDs(t *testing.T) {
	s, _ := testServer(t)
	for _, ok := range []string{"QB-001", "MP-20261125-01", "a", "job.v2_x"} {
		if _, err := s.jobDir(ok); err != nil {
			t.Errorf("jobDir(%q) refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "_catalog", "-x", "a/b", `a\b`, "a..b", strings.Repeat("x", 65), "任务"} {
		if _, err := s.jobDir(bad); err == nil {
			t.Errorf("jobDir(%q) accepted", bad)
		}
	}
}

func TestTokensAndEndpoints(t *testing.T) {
	_, ts := testServer(t)
	list := `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`
	cases := []struct {
		path, token string
		want        int
	}{
		{"/mcp", testFull, 200},
		{"/mcp", testReview, 401},
		{"/mcp", "", 401},
		{"/mcp-review", testReview, 200},
		{"/mcp-review", testFull, 401},
	}
	for _, c := range cases {
		if code, _ := post(t, ts.URL+c.path, c.token, list); code != c.want {
			t.Errorf("%s with token %q: HTTP %d, want %d", c.path, c.token[:min(len(c.token), 6)], code, c.want)
		}
	}
	resp, err := http.Get(ts.URL + "/mcp")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("GET /mcp without token: %d", resp.StatusCode)
	}
}

func TestInitializeNotificationsAndBatches(t *testing.T) {
	_, ts := testServer(t)
	code, raw := post(t, ts.URL+"/mcp", testFull, `{"jsonrpc":"2.0","id":7,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}`)
	var init rpcResp
	if code != 200 || json.Unmarshal(raw, &init) != nil {
		t.Fatalf("initialize: %d %s", code, raw)
	}
	res := init.Result.(map[string]any)
	if res["protocolVersion"] != "2025-03-26" || string(init.ID) != "7" {
		t.Errorf("initialize result %v id %s", res, init.ID)
	}
	if code, raw := post(t, ts.URL+"/mcp", testFull, `{"jsonrpc":"2.0","method":"notifications/initialized"}`); code != http.StatusAccepted || len(bytes.TrimSpace(raw)) != 0 {
		t.Errorf("notification: %d %q", code, raw)
	}
	code, raw = post(t, ts.URL+"/mcp", testFull, `[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/x"},{"jsonrpc":"2.0","id":"b","method":"nope"}]`)
	var batch []rpcResp
	if code != 200 || json.Unmarshal(raw, &batch) != nil || len(batch) != 2 {
		t.Fatalf("batch: %d %s", code, raw)
	}
	if batch[0].Error != nil || batch[1].Error == nil || batch[1].Error.Code != -32601 {
		t.Errorf("batch answers %+v %+v", batch[0], batch[1])
	}
}

func TestReviewEndpointOnlyHasReadOnlyTools(t *testing.T) {
	_, ts := testServer(t)
	_, raw := post(t, ts.URL+"/mcp-review", testReview, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	var resp struct {
		Result struct {
			Tools []struct{ Name string } `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, tl := range resp.Result.Tools {
		names = append(names, tl.Name)
	}
	if got := strings.Join(names, ","); got != "jobs_list,job_manifest,job_files,job_file_link,review_inspect,review_render" {
		t.Errorf("review tools: %s", got)
	}
	for _, name := range []string{"win_powershell", "job_open", "cad_save"} {
		_, raw := post(t, ts.URL+"/mcp-review", testReview, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"`+name+`","arguments":{}}}`)
		var r rpcResp
		_ = json.Unmarshal(raw, &r)
		if r.Error == nil || r.Error.Code != -32602 {
			t.Errorf("review %s: %s", name, raw)
		}
	}
}

func TestPublishLinkAndDownload(t *testing.T) {
	s, ts := testServer(t)
	dir := filepath.Join(s.cfg.WorkRoot, "QB-001")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeJob(dir, jobInfo{Job: "QB-001", Status: "open", Created: time.Now().Format(time.RFC3339)}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "QB-0001.dxf"), []byte("0\nEOF\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := s.jobPublish("QB-001", ""); err == nil {
		t.Error("publish without a summary was accepted")
	}
	res, err := s.jobPublish("QB-001", "one plate")
	if err != nil || res["isError"] == true {
		t.Fatalf("publish: %v %v", err, res)
	}
	var manifest struct {
		Files []fileInfo `json:"files"`
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if json.Unmarshal(raw, &manifest) != nil || len(manifest.Files) != 1 || manifest.Files[0].SHA256 == "" {
		t.Fatalf("manifest: %s", raw)
	}
	if j, _ := readJob(dir); j.Status != "published" || j.Files != 1 {
		t.Errorf("job after publish: %+v", j)
	}
	if _, err := s.fileLink("QB-001", "../QB-001/../../x"); err == nil {
		t.Error("link outside the job folder was issued")
	}
	res, err = s.fileLink("QB-001", "QB-0001.dxf")
	if err != nil {
		t.Fatal(err)
	}
	var link struct {
		URL string `json:"url"`
	}
	_ = json.Unmarshal([]byte(res["content"].([]any)[0].(map[string]any)["text"].(string)), &link)
	path := strings.TrimPrefix(link.URL, s.cfg.PublicBase)
	for i := 0; i < 5; i++ {
		resp, err := http.Get(ts.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != 200 || string(body) != "0\nEOF\n" {
			t.Fatalf("download %d: %d %q", i+1, resp.StatusCode, body)
		}
	}
	resp, _ := http.Get(ts.URL + path)
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("sixth download: %d, want 404", resp.StatusCode)
	}
	resp, _ = http.Get(ts.URL + "/dl/not-a-token")
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("unknown link: %d", resp.StatusCode)
	}
}

func TestPublishLeavesOutCADCraftBackups(t *testing.T) {
	s, _ := testServer(t)
	dir := filepath.Join(s.cfg.WorkRoot, "QB-002")
	_ = os.MkdirAll(dir, 0o755)
	for _, name := range []string{"QB-0004.dxf", "QB-0004.dxf.bak", "QB-0004.BAK"} {
		_ = os.WriteFile(filepath.Join(dir, name), []byte(name), 0o644)
	}
	if _, err := s.jobPublish("QB-002", "one plate, saved twice"); err != nil {
		t.Fatal(err)
	}
	var manifest struct {
		Files []fileInfo `json:"files"`
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if json.Unmarshal(raw, &manifest) != nil || len(manifest.Files) != 1 || manifest.Files[0].Name != "QB-0004.dxf" {
		t.Errorf("manifest files: %s", raw)
	}
}

func TestExpiredLinksStopWorking(t *testing.T) {
	s, ts := testServer(t)
	f := filepath.Join(s.cfg.WorkRoot, "x.dxf")
	_ = os.WriteFile(f, []byte("x"), 0o644)
	s.links.links["old"] = &link{path: f, name: "x.dxf", expires: time.Now().Add(-time.Second), left: 5}
	resp, _ := http.Get(ts.URL + "/dl/old")
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("expired link: %d", resp.StatusCode)
	}
}

func TestCADToolsNeedAnOpenJob(t *testing.T) {
	s, _ := testServer(t)
	if _, err := s.cadCall(t.Context(), "save", map[string]any{"job": "never-opened", "path": "x.dxf"}); err == nil {
		t.Error("cad call on a job that was never opened was accepted")
	}
}

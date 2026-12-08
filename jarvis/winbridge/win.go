package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

const createNoWindow = 0x08000000

func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}

// encodedPS runs a script through powershell.exe -EncodedCommand with UTF-8 output.
func encodedPS(ctx context.Context, script string) *exec.Cmd {
	full := "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " +
		"$OutputEncoding=[System.Text.Encoding]::UTF8;\n" + script
	u := utf16.Encode([]rune(full))
	b := make([]byte, len(u)*2)
	for i, c := range u {
		b[2*i] = byte(c)
		b[2*i+1] = byte(c >> 8)
	}
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
		"-EncodedCommand", base64.StdEncoding.EncodeToString(b))
	hideWindow(cmd)
	return cmd
}

func (s *server) winPowerShell(ctx context.Context, script string, timeoutS float64) (map[string]any, error) {
	if strings.TrimSpace(script) == "" {
		return nil, badParam("script is required")
	}
	cctx, cancel := context.WithTimeout(ctx, time.Duration(timeoutS*float64(time.Second)))
	defer cancel()
	cmd := encodedPS(cctx, script)
	cmd.Dir = s.cfg.WorkRoot
	start := time.Now()
	out, err := cmd.CombinedOutput()
	code := 0
	var ee *exec.ExitError
	switch {
	case errors.As(err, &ee):
		code = ee.ExitCode()
	case err != nil && cctx.Err() != nil:
		return toolError(fmt.Sprintf("timed out after %.0fs\n%s", timeoutS, tail(string(out), 32000))), nil
	case err != nil:
		return nil, err
	}
	text := fmt.Sprintf("exit code %d (%.1fs)\n%s", code, time.Since(start).Seconds(), tail(string(out), 32000))
	if code != 0 {
		return toolError(text), nil
	}
	return toolText(text), nil
}

const screenshotPS = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$g.Dispose()
$max = %d
if ($bmp.Width -gt $max) {
  $h = [int]($bmp.Height * $max / $bmp.Width)
  $small = New-Object System.Drawing.Bitmap $bmp, $max, $h
  $bmp.Dispose(); $bmp = $small
}
$bmp.Save('%s', [System.Drawing.Imaging.ImageFormat]::Png)
"$($bmp.Width)x$($bmp.Height)"
$bmp.Dispose()
`

func (s *server) winScreenshot(ctx context.Context, maxWidth int) (map[string]any, error) {
	path := filepath.Join(s.cfg.LogDir, "shots", "desktop-"+time.Now().Format("20060102-150405")+".png")
	cctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	out, err := encodedPS(cctx, fmt.Sprintf(screenshotPS, maxWidth, strings.ReplaceAll(path, "'", "''"))).CombinedOutput()
	if err != nil {
		return toolError("screenshot failed (is the gateway running in the desktop session?): " + err.Error() + "\n" + tail(string(out), 2000)), nil
	}
	png, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return map[string]any{"content": []any{
		map[string]any{"type": "text", "text": fmt.Sprintf("Desktop %s, saved as %s", strings.TrimSpace(string(out)), path)},
		map[string]any{"type": "image", "mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(png)},
	}}, nil
}

func (s *server) winStartApp(args map[string]any) (map[string]any, error) {
	path := str(args, "path")
	if path == "" {
		return nil, badParam("path is required")
	}
	var argv []string
	if list, ok := args["args"].([]any); ok {
		for _, a := range list {
			if v, ok := a.(string); ok {
				argv = append(argv, v)
			}
		}
	}
	cmd := exec.Command(path, argv...)
	cmd.Dir = s.cfg.WorkRoot
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	pid := cmd.Process.Pid
	_ = cmd.Process.Release()
	return toolJSON(map[string]any{"started": path, "args": argv, "pid": pid}), nil
}

var (
	kernel32         = syscall.NewLazyDLL("kernel32.dll")
	procTick64       = kernel32.NewProc("GetTickCount64")
	procDiskFree     = kernel32.NewProc("GetDiskFreeSpaceExW")
	procSessionOfPid = kernel32.NewProc("ProcessIdToSessionId")
)

func diskFreeGB(root string) float64 {
	p, err := syscall.UTF16PtrFromString(root)
	if err != nil {
		return -1
	}
	var free, total, totalFree uint64
	r, _, _ := procDiskFree.Call(uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(&free)), uintptr(unsafe.Pointer(&total)), uintptr(unsafe.Pointer(&totalFree)))
	if r == 0 {
		return -1
	}
	return float64(free) / (1 << 30)
}

var (
	cadVerOnce sync.Once
	cadVer     string
)

func (s *server) cadcraftVersion(ctx context.Context) string {
	cadVerOnce.Do(func() {
		cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		cmd := exec.CommandContext(cctx, s.cfg.CadcraftCLI, "--version")
		hideWindow(cmd)
		out, err := cmd.Output()
		if err != nil {
			cadVer = "unknown: " + err.Error()
			return
		}
		cadVer = strings.TrimSpace(string(out))
	})
	return cadVer
}

func (s *server) winSystemInfo(ctx context.Context) (map[string]any, error) {
	host, _ := os.Hostname()
	who := ""
	if u, err := user.Current(); err == nil {
		who = u.Username
	}
	ms, _, _ := procTick64.Call()
	var session uint32
	procSessionOfPid.Call(uintptr(os.Getpid()), uintptr(unsafe.Pointer(&session)))
	return toolJSON(map[string]any{
		"host":             host,
		"user":             who,
		"session_id":       session,
		"interactive":      session != 0,
		"uptime_hours":     fmt.Sprintf("%.1f", float64(ms)/3.6e6),
		"disk_c_free_gb":   fmt.Sprintf("%.1f", diskFreeGB(`C:\`)),
		"cadcraft":         s.cadcraftVersion(ctx),
		"gateway":          version,
		"gateway_uptime_s": int(time.Since(s.started).Seconds()),
		"cad_sessions":     s.cad.count(),
		"work_root":        s.cfg.WorkRoot,
	}), nil
}

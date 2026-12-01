package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mohammed-w-mosabeh/hirz/agent/internal/agent"
)

func TestCLI(t *testing.T) {
	pub, _, _ := ed25519.GenerateKey(nil)
	code := "hirz_agt_enroll_" + strings.Repeat("c", 43)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/v1/enroll":
			_ = json.NewEncoder(w).Encode(map[string]string{"agentId": "agt_1", "token": "hirz_agt_" + strings.Repeat("t", 43),
				"signingKey": base64.RawURLEncoding.EncodeToString(pub)})
		default:
			w.WriteHeader(401)
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	env := map[string]string{"HIRZ_AGENT_STATE": filepath.Join(dir, "agent.json")}
	get := func(k string) string { return env[k] }
	var out, errw strings.Builder
	ctx := context.Background()

	if run(ctx, nil, get, &out, &errw) != 1 || run(ctx, []string{"nope"}, get, &out, &errw) != 1 {
		t.Fatal("usage errors should exit 1")
	}
	if run(ctx, []string{"version"}, get, &out, &errw) != 0 || !strings.Contains(out.String(), "hirz-agent") {
		t.Fatal("version")
	}
	if run(ctx, []string{"run"}, get, &out, &errw) != 2 {
		t.Fatal("run before enrol should exit 2")
	}
	codeFile := filepath.Join(dir, "code.txt")
	_ = os.WriteFile(codeFile, []byte(code+"\n"), 0o600)
	if run(ctx, []string{"enroll", "--server", srv.URL, "--code-file", codeFile}, get, &out, &errw) != 1 {
		t.Fatal("plain http without --allow-http should be refused")
	}
	if run(ctx, []string{"enroll", "--server", srv.URL}, get, &out, &errw) != 1 {
		t.Fatal("missing code file should be a usage error")
	}
	if run(ctx, []string{"enroll", "--server", srv.URL, "--code-file", filepath.Join(dir, "none"), "--allow-http"}, get, &out, &errw) != 1 {
		t.Fatal("unreadable code file")
	}
	if c := run(ctx, []string{"enroll", "--server", srv.URL, "--code-file", codeFile, "--allow-http"}, get, &out, &errw); c != 0 {
		t.Fatalf("enroll exit %d: %s", c, errw.String())
	}
	// The server refuses the token: a run fails with exit 3.
	if c := run(ctx, []string{"run", "--once"}, get, &out, &errw); c != 3 {
		t.Fatalf("run exit %d", c)
	}
	if c := run(ctx, []string{"run"}, get, &out, &errw); c != 3 {
		t.Fatalf("loop exit %d", c)
	}
	if run(ctx, []string{"run"}, func(string) string { return "" }, &out, &errw) != 1 {
		t.Fatal("no state path")
	}
}

func TestPostureCLI(t *testing.T) {
	code := "hirz_pst_enroll_" + strings.Repeat("c", 43)
	var sent map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/v1/posture/enroll":
			_ = json.NewEncoder(w).Encode(map[string]string{"deviceId": "dev_1", "token": "hirz_pst_" + strings.Repeat("t", 43)})
		case "/api/agent/v1/posture":
			_ = json.NewDecoder(r.Body).Decode(&sent)
			w.WriteHeader(204)
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	collectSys = func() agent.Sys {
		return agent.Sys{
			GOOS:     "linux",
			Run:      func(context.Context, string, ...string) (string, error) { return "", os.ErrNotExist },
			ReadFile: func(string) ([]byte, error) { return nil, os.ErrNotExist },
			Getenv:   func(string) string { return "" },
			UID:      1000,
		}
	}
	dir := t.TempDir()
	env := map[string]string{"HIRZ_AGENT_STATE": filepath.Join(dir, "agent.json")}
	get := func(k string) string { return env[k] }
	var out, errw strings.Builder
	ctx := context.Background()

	if run(ctx, []string{"posture"}, get, &out, &errw) != 1 || run(ctx, []string{"posture", "x"}, get, &out, &errw) != 1 {
		t.Fatal("usage errors should exit 1")
	}
	if run(ctx, []string{"posture", "run"}, get, &out, &errw) != 2 {
		t.Fatal("run before enrolment should exit 2")
	}
	out.Reset()
	if run(ctx, []string{"posture", "run", "--dry-run"}, get, &out, &errw) != 0 || !strings.Contains(out.String(), `"os": "linux"`) {
		t.Fatalf("dry run: %s", out.String())
	}
	codeFile := filepath.Join(dir, "code")
	_ = os.WriteFile(codeFile, []byte(code), 0o600)
	if run(ctx, []string{"posture", "enroll", "--server", srv.URL, "--code-file", codeFile}, get, &out, &errw) != 1 {
		t.Fatal("plain http needs --allow-http")
	}
	if run(ctx, []string{"posture", "enroll", "--server", srv.URL, "--code-file", codeFile, "--allow-http"}, get, &out, &errw) != 0 {
		t.Fatalf("enroll: %s", errw.String())
	}
	if _, err := os.Stat(filepath.Join(dir, "posture.json")); err != nil {
		t.Fatal("state not saved next to the agent state")
	}
	if run(ctx, []string{"posture", "run"}, get, &out, &errw) != 0 || sent["os"] != "linux" {
		t.Fatalf("run: %s %v", errw.String(), sent)
	}
}

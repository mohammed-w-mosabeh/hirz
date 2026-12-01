package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Device check-in client (ADR 0030 amendment 30b). Separate from the network agent: its own code,
// token and state file, and it never scans anything.

var postureCodeRE = regexp.MustCompile(`^hirz_pst_enroll_[A-Za-z0-9_-]{43}$`)

// PostureState is what `posture enroll` leaves on disk (mode 0600).
type PostureState struct {
	Server    string `json:"server"`
	DeviceID  string `json:"deviceId"`
	Token     string `json:"token"`
	AllowHTTP bool   `json:"allowHttp,omitempty"`
}

// PostureStatePath: $HIRZ_POSTURE_STATE, else posture.json next to the agent state.
func PostureStatePath(getenv func(string) string) (string, error) {
	if p := getenv("HIRZ_POSTURE_STATE"); p != "" {
		return p, nil
	}
	if a := getenv("HIRZ_AGENT_STATE"); a != "" {
		return filepath.Join(filepath.Dir(a), "posture.json"), nil
	}
	if x := getenv("XDG_CONFIG_HOME"); x != "" {
		return filepath.Join(x, "hirz-agent", "posture.json"), nil
	}
	if a := getenv("APPDATA"); a != "" { // Windows
		return filepath.Join(a, "hirz-agent", "posture.json"), nil
	}
	home := getenv("HOME")
	if home == "" {
		return "", errors.New("set HIRZ_POSTURE_STATE or HOME")
	}
	return filepath.Join(home, ".config", "hirz-agent", "posture.json"), nil
}

func SavePostureState(path string, s PostureState) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func LoadPostureState(path string) (PostureState, error) {
	var s PostureState
	b, err := os.ReadFile(path)
	if err != nil {
		return s, fmt.Errorf("not set up for check-ins (%s): run `hirz-agent posture enroll` first", path)
	}
	if err := json.Unmarshal(b, &s); err != nil || s.Server == "" || s.Token == "" {
		return s, fmt.Errorf("state file %s is damaged: enrol again", path)
	}
	return s, nil
}

// PostureEnroll exchanges the one-time code from the Devices page for a check-in token.
func PostureEnroll(ctx context.Context, server, code, platform string, hc *http.Client) (PostureState, error) {
	code = strings.TrimSpace(code)
	if !postureCodeRE.MatchString(code) {
		return PostureState{}, errors.New("that is not a Hirz device check-in code")
	}
	c := &Client{Server: server, HTTP: hc}
	var r struct {
		DeviceID string `json:"deviceId"`
		Token    string `json:"token"`
	}
	err := c.do(ctx, http.MethodPost, "/api/agent/v1/posture/enroll",
		map[string]string{"code": code, "version": Version, "platform": platform}, &r)
	if errors.Is(err, ErrAuth) {
		return PostureState{}, errors.New("the code was refused: it may be used or expired (1 hour)")
	}
	if err != nil {
		return PostureState{}, err
	}
	return PostureState{Server: server, DeviceID: r.DeviceID, Token: r.Token}, nil
}

// SendPosture posts one check-in.
func (c *Client) SendPosture(ctx context.Context, r PostureReport) error {
	return c.do(ctx, http.MethodPost, "/api/agent/v1/posture", r, nil)
}

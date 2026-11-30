package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// State is what enrolment leaves on disk (mode 0600).
type State struct {
	Server     string `json:"server"`
	AgentID    string `json:"agentId"`
	Token      string `json:"token"`
	SigningKey string `json:"signingKey"`
	AllowHTTP  bool   `json:"allowHttp,omitempty"`
}

// StatePath: $HIRZ_AGENT_STATE, else $XDG_CONFIG_HOME/hirz-agent/agent.json, else ~/.config/….
func StatePath(getenv func(string) string) (string, error) {
	if p := getenv("HIRZ_AGENT_STATE"); p != "" {
		return p, nil
	}
	if x := getenv("XDG_CONFIG_HOME"); x != "" {
		return filepath.Join(x, "hirz-agent", "agent.json"), nil
	}
	home := getenv("HOME")
	if home == "" {
		return "", errors.New("set HIRZ_AGENT_STATE or HOME")
	}
	return filepath.Join(home, ".config", "hirz-agent", "agent.json"), nil
}

// SaveState writes the state file with mode 0600 (directory 0700).
func SaveState(path string, s State) error {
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

// LoadState reads and sanity-checks the state file.
func LoadState(path string) (State, error) {
	var s State
	b, err := os.ReadFile(path)
	if err != nil {
		return s, fmt.Errorf("not enrolled (%s): run `hirz-agent enroll` first", path)
	}
	if err := json.Unmarshal(b, &s); err != nil || s.Server == "" || s.Token == "" || s.SigningKey == "" {
		return s, fmt.Errorf("state file %s is damaged: enrol again", path)
	}
	return s, nil
}

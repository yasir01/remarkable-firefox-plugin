package main

// Registration with Firefox (per user, no admin rights) and the helper's config file.
//
// Windows: manifest JSON in the config folder + registry value
//          HKCU\Software\Mozilla\NativeMessagingHosts\rmclip_helper = <manifest path>
// macOS:   ~/Library/Application Support/Mozilla/NativeMessagingHosts/rmclip_helper.json
// Linux:   ~/.mozilla/native-messaging-hosts/rmclip_helper.json

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

const (
	hostName    = "rmclip_helper"
	extensionID = "{c91dc24a-461e-403f-b9b6-8e2aebb435ea}" // must match browser_specific_settings.gecko.id
	regKey      = `HKCU\Software\Mozilla\NativeMessagingHosts\` + hostName
)

type Config struct {
	Allowed []string `json:"allowed"`
}

// configDir: %AppData%\rmclip-helper on Windows, ~/Library/Application Support/rmclip-helper on macOS.
// RMCLIP_HELPER_CONFIG_DIR overrides it (used by the tests).
func configDir() (string, error) {
	if d := os.Getenv("RMCLIP_HELPER_CONFIG_DIR"); d != "" {
		return d, nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "rmclip-helper"), nil
}

func configPath() (string, error) {
	d, err := configDir()
	return filepath.Join(d, "config.json"), err
}

func LoadConfig() (*Config, error) {
	p, err := configPath()
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return nil, errors.New("the helper has no allowed folders yet; run: rmclip-helper install --allow <folder>")
	}
	if err != nil {
		return nil, err
	}
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("config file %s is not valid JSON: %w", p, err)
	}
	return &c, nil
}

func manifestPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	switch runtime.GOOS {
	case "windows":
		d, err := configDir()
		return filepath.Join(d, hostName+".json"), err
	case "darwin":
		return filepath.Join(home, "Library", "Application Support", "Mozilla", "NativeMessagingHosts", hostName+".json"), nil
	default:
		return filepath.Join(home, ".mozilla", "native-messaging-hosts", hostName+".json"), nil
	}
}

func cmdInstall(args []string) error {
	var allowed []string
	for i := 0; i < len(args); i++ {
		if args[i] == "--allow" && i+1 < len(args) {
			abs, err := filepath.Abs(args[i+1])
			if err != nil {
				return err
			}
			st, err := os.Stat(abs)
			if err != nil || !st.IsDir() {
				return fmt.Errorf("--allow %q: not an existing folder", args[i+1])
			}
			allowed = append(allowed, abs)
			i++
		} else {
			return fmt.Errorf("unexpected argument %q (use --allow <folder>)", args[i])
		}
	}
	if len(allowed) == 0 {
		return errors.New("give at least one folder: install --allow <folder>")
	}

	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return err
	}

	dir, err := configDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	cfgFile, _ := configPath()
	cfg, _ := json.MarshalIndent(Config{Allowed: allowed}, "", "  ")
	if err := os.WriteFile(cfgFile, cfg, 0o644); err != nil {
		return err
	}

	manifest, _ := json.MarshalIndent(map[string]any{
		"name":               hostName,
		"description":        "Saves clips from reMarkable Web Clipper into allowed folders",
		"path":               exe,
		"type":               "stdio",
		"allowed_extensions": []string{extensionID},
	}, "", "  ")
	mp, err := manifestPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(mp), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(mp, manifest, 0o644); err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		out, err := exec.Command("reg", "add", regKey, "/ve", "/t", "REG_SZ", "/d", mp, "/f").CombinedOutput()
		if err != nil {
			return fmt.Errorf("registering with Firefox failed: %v: %s", err, out)
		}
	}

	fmt.Printf("Installed.\n  Helper:   %s\n  Manifest: %s\n  Config:   %s\n  Allowed folders:\n", exe, mp, cfgFile)
	for _, a := range allowed {
		fmt.Printf("    %s\n", a)
	}
	fmt.Println("If you move the helper program, run install again.")
	return nil
}

func cmdUninstall() error {
	mp, err := manifestPath()
	if err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		_ = exec.Command("reg", "delete", regKey, "/f").Run()
	}
	_ = os.Remove(mp)
	cfg, _ := configPath()
	_ = os.Remove(cfg)
	if d, err := configDir(); err == nil {
		_ = os.Remove(d) // only if empty
	}
	fmt.Println("Uninstalled. The helper program itself can now be deleted.")
	return nil
}

func cmdStatus() error {
	mp, _ := manifestPath()
	cfgFile, _ := configPath()
	_, mErr := os.Stat(mp)
	fmt.Printf("Version:  %s\nManifest: %s (%s)\nConfig:   %s\n", version, mp, map[bool]string{true: "present", false: "missing"}[mErr == nil], cfgFile)
	if runtime.GOOS == "windows" {
		out, err := exec.Command("reg", "query", regKey, "/ve").CombinedOutput()
		if err != nil {
			fmt.Println("Registry: not registered")
		} else {
			fmt.Printf("Registry: %s\n", firstValueLine(string(out)))
		}
	}
	cfg, err := LoadConfig()
	if err != nil {
		fmt.Println("Allowed folders: none (", err, ")")
		return nil
	}
	fmt.Println("Allowed folders:")
	for _, a := range cfg.Allowed {
		fmt.Printf("  %s\n", a)
	}
	return nil
}

func firstValueLine(s string) string {
	for _, line := range splitLines(s) {
		if len(line) > 0 && line[0] == ' ' {
			return line
		}
	}
	return s
}

func splitLines(s string) []string {
	var out []string
	start := 0
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			out = append(out, s[start:i])
			start = i + 1
		}
	}
	return append(out, s[start:])
}

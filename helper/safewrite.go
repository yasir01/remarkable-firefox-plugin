package main

// Safe file writing: everything the helper writes must end up inside one of the allowed folders
// from its own config file. The extension can choose a folder, but never one outside those.

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Writer holds the allowed roots, already resolved to their real paths (links followed).
type Writer struct {
	roots []string // real paths, links followed: the final check
	given []string // as written in the config: so a folder given through a link is recognised too
}

func NewWriter(allowed []string) (*Writer, error) {
	w := &Writer{}
	for _, a := range allowed {
		if !filepath.IsAbs(a) {
			return nil, fmt.Errorf("allowed folder must be an absolute path: %q", a)
		}
		real, err := filepath.EvalSymlinks(filepath.Clean(a))
		if err != nil {
			return nil, fmt.Errorf("allowed folder %q: %w", a, err)
		}
		w.roots = append(w.roots, real)
		w.given = append(w.given, filepath.Clean(a))
	}
	if len(w.roots) == 0 {
		return nil, errors.New("no allowed folders configured; run the helper with: install --allow <folder>")
	}
	return w, nil
}

// Windows and (by default) macOS file systems ignore case.
func fold(p string) string {
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		return strings.ToLower(p)
	}
	return p
}

// within reports whether path p is root itself or below it. Both must be clean absolute paths.
func within(root, p string) bool {
	rel, err := filepath.Rel(fold(root), fold(p))
	if err != nil || filepath.IsAbs(rel) {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

func (w *Writer) allowed(p string) bool {
	for _, r := range w.roots {
		if within(r, p) {
			return true
		}
	}
	return false
}

// allowedAsGiven is the first, by-name check on a folder the extension sends; realAllowed follows.
func (w *Writer) allowedAsGiven(p string) bool {
	if w.allowed(p) {
		return true
	}
	for _, r := range w.given {
		if within(r, p) {
			return true
		}
	}
	return false
}

// realAllowed resolves links in an existing path and checks the real location is allowed.
func (w *Writer) realAllowed(p string) error {
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return err
	}
	if !w.allowed(real) {
		return fmt.Errorf("%q is outside the allowed folders", p)
	}
	return nil
}

// Characters that are invalid in names on Windows or macOS.
const badNameChars = "<>:\"/\\|?*"

// checkName validates one path component sent by the extension. It is refused, not repaired.
func checkName(name string) error {
	if name == "" || name == "." || name == ".." {
		return fmt.Errorf("invalid name %q", name)
	}
	if len(name) > 200 {
		return fmt.Errorf("name too long: %q", name)
	}
	if strings.ContainsAny(name, badNameChars) || strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") || strings.HasPrefix(name, " ") {
		return fmt.Errorf("invalid characters in name %q", name)
	}
	for _, r := range name {
		if r < 32 {
			return fmt.Errorf("control character in name %q", name)
		}
	}
	// Windows device names (NUL, COM1, con.txt …) open a device instead of a file.
	base := strings.ToUpper(strings.TrimSpace(strings.SplitN(name, ".", 2)[0]))
	if reservedNames[base] {
		return fmt.Errorf("reserved name %q", name)
	}
	return nil
}

var reservedNames = func() map[string]bool {
	m := map[string]bool{"CON": true, "PRN": true, "AUX": true, "NUL": true, "CONIN$": true, "CONOUT$": true}
	for _, d := range "123456789¹²³" {
		m["COM"+string(d)] = true
		m["LPT"+string(d)] = true
	}
	return m
}()

// Only the kinds of file a clip contains. Nothing that runs when double-clicked (.exe, .bat, .lnk …).
var allowedExtensions = map[string]bool{
	".md": true, ".html": true, ".pdf": true, ".epub": true,
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".svg": true, ".webp": true,
}

func checkExtension(name string) error {
	if !allowedExtensions[strings.ToLower(filepath.Ext(name))] {
		return fmt.Errorf("file type not allowed: %q", name)
	}
	return nil
}

// mkdirAllChecked creates p and any missing parents, but first checks where the deepest existing
// folder really is (links followed), and checks each new folder as it is made. So a link inside an
// allowed folder can't be used to create folders somewhere else.
func (w *Writer) mkdirAllChecked(p string) error {
	var missing []string
	existing := p
	for {
		fi, err := os.Lstat(existing)
		if err == nil {
			if !fi.IsDir() && fi.Mode()&os.ModeSymlink == 0 {
				return fmt.Errorf("%q is not a folder", existing)
			}
			break
		}
		if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		parent := filepath.Dir(existing)
		if parent == existing {
			return fmt.Errorf("no existing parent for %q", p)
		}
		missing = append(missing, filepath.Base(existing))
		existing = parent
	}
	if err := w.realAllowed(existing); err != nil {
		return err
	}
	cur := existing
	for i := len(missing) - 1; i >= 0; i-- {
		cur = filepath.Join(cur, missing[i])
		if err := os.Mkdir(cur, 0o755); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
		if err := w.realAllowed(cur); err != nil {
			return err
		}
	}
	return nil
}

// checkRelPath validates "images/img-001.png": forward slashes only, every part a valid name.
func checkRelPath(p string) ([]string, error) {
	if p == "" || strings.HasPrefix(p, "/") || strings.Contains(p, "\\") {
		return nil, fmt.Errorf("invalid relative path %q", p)
	}
	parts := strings.Split(p, "/")
	if len(parts) > 4 {
		return nil, fmt.Errorf("path too deep: %q", p)
	}
	for _, part := range parts {
		if err := checkName(part); err != nil {
			return nil, err
		}
	}
	return parts, nil
}

// MakeClipDir creates folder/name, adding " (2)", " (3)"… if it already exists. folder is created if
// missing. Returns the real path of the new directory.
func (w *Writer) MakeClipDir(folder, name string) (string, error) {
	if !filepath.IsAbs(folder) {
		return "", fmt.Errorf("folder must be an absolute path: %q", folder)
	}
	folder = filepath.Clean(folder)
	if !w.allowedAsGiven(folder) {
		return "", fmt.Errorf("%q is not inside an allowed folder. Allowed: %s", folder, strings.Join(w.roots, ", "))
	}
	if err := checkName(name); err != nil {
		return "", err
	}
	// A link inside the allowed folder could point elsewhere: check where it really goes, before creating anything.
	if err := w.mkdirAllChecked(folder); err != nil {
		return "", err
	}
	for i := 1; i <= 100; i++ {
		candidate := name
		if i > 1 {
			candidate = fmt.Sprintf("%s (%d)", name, i)
		}
		dir := filepath.Join(folder, candidate)
		err := os.Mkdir(dir, 0o755)
		if err == nil {
			return filepath.EvalSymlinks(dir)
		}
		if !errors.Is(err, os.ErrExist) {
			return "", err
		}
	}
	return "", fmt.Errorf("too many clips named %q", name)
}

// WriteFile writes data to dir/relPath without ever overwriting an existing file.
func (w *Writer) WriteFile(dir, relPath string, data []byte) (string, error) {
	if !filepath.IsAbs(dir) {
		return "", fmt.Errorf("dir must be an absolute path: %q", dir)
	}
	dir = filepath.Clean(dir)
	if err := w.realAllowed(dir); err != nil {
		return "", err
	}
	parts, err := checkRelPath(relPath)
	if err != nil {
		return "", err
	}
	if err := checkExtension(parts[len(parts)-1]); err != nil {
		return "", err
	}
	target := filepath.Join(append([]string{dir}, parts...)...)
	parent := filepath.Dir(target)
	if err := w.mkdirAllChecked(parent); err != nil {
		return "", err
	}
	// O_EXCL: fails if anything (file or link) already has this name, so nothing is overwritten
	// and an existing link is never followed.
	f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return "", err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(target)
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	return target, nil
}

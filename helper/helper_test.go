package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func newTestWriter(t *testing.T) (*Writer, string, string) {
	t.Helper()
	base := t.TempDir()
	allowed := filepath.Join(base, "vault", "raw")
	outside := filepath.Join(base, "outside")
	for _, d := range []string{allowed, outside} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	w, err := NewWriter([]string{allowed})
	if err != nil {
		t.Fatal(err)
	}
	return w, w.roots[0], outside
}

func TestMakeDirAndWrite(t *testing.T) {
	w, root, _ := newTestWriter(t)
	dir, err := w.MakeClipDir(root, "2026-12-19 1432 Title")
	if err != nil {
		t.Fatal(err)
	}
	p, err := w.WriteFile(dir, "images/img-001.png", []byte("png"))
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(p); string(b) != "png" {
		t.Fatalf("wrote %q", b)
	}
	// Same name again gets " (2)".
	dir2, err := w.MakeClipDir(root, "2026-12-19 1432 Title")
	if err != nil || !strings.HasSuffix(dir2, "Title (2)") {
		t.Fatalf("second dir %q, %v", dir2, err)
	}
}

func TestSubfolderOfAllowedIsFine(t *testing.T) {
	w, root, _ := newTestWriter(t)
	if _, err := w.MakeClipDir(filepath.Join(root, "web"), "clip"); err != nil {
		t.Fatal(err)
	}
}

func TestNeverOverwrites(t *testing.T) {
	w, root, _ := newTestWriter(t)
	dir, _ := w.MakeClipDir(root, "c")
	if _, err := w.WriteFile(dir, "clip.md", []byte("one")); err != nil {
		t.Fatal(err)
	}
	if _, err := w.WriteFile(dir, "clip.md", []byte("two")); err == nil {
		t.Fatal("second write to the same file should fail")
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "clip.md")); string(b) != "one" {
		t.Fatalf("file changed to %q", b)
	}
}

func TestRefusesOutsideFolders(t *testing.T) {
	w, root, outside := newTestWriter(t)
	cases := []struct{ folder, name string }{
		{outside, "x"},
		{filepath.Join(root, ".."), "x"},
		{filepath.Join(root, "..", "rawx"), "x"},
		{"relative/path", "x"},
		{root, ".."},
		{root, "a/b"},
		{root, `a\b`},
		{root, "bad:name"},
	}
	for _, c := range cases {
		if _, err := w.MakeClipDir(c.folder, c.name); err == nil {
			t.Errorf("MakeClipDir(%q, %q) should fail", c.folder, c.name)
		}
	}
	dir, _ := w.MakeClipDir(root, "ok")
	for _, rel := range []string{"../x.md", "/etc/x", `..\x`, "a/../../x", "", "images/", "a/b/c/d/e"} {
		if _, err := w.WriteFile(dir, rel, []byte("x")); err == nil {
			t.Errorf("WriteFile(%q) should fail", rel)
		}
	}
	if _, err := w.WriteFile(outside, "x.md", []byte("x")); err == nil {
		t.Error("WriteFile into an outside dir should fail")
	}
}

func TestRefusesLinkPointingOutside(t *testing.T) {
	w, root, outside := newTestWriter(t)
	link := filepath.Join(root, "escape")
	if err := os.Symlink(outside, link); err != nil {
		if runtime.GOOS == "windows" {
			t.Skip("creating symlinks needs Developer Mode on Windows:", err)
		}
		t.Fatal(err)
	}
	if _, err := w.MakeClipDir(link, "x"); err == nil {
		t.Error("a link inside the allowed folder that points outside must be refused")
	}
	if _, err := w.WriteFile(link, "x.md", []byte("x")); err == nil {
		t.Error("writing through an escaping link must be refused")
	}
}

func TestWithinCaseAndPrefix(t *testing.T) {
	sep := string(filepath.Separator)
	root := sep + filepath.Join("a", "raw")
	if within(root, sep+filepath.Join("a", "rawx")) {
		t.Error("sibling with shared prefix must not count as inside")
	}
	if !within(root, root) || !within(root, filepath.Join(root, "x", "y")) {
		t.Error("root and children are inside")
	}
}

// End to end over the native messaging framing, the way Firefox talks to the helper.
func TestServeProtocol(t *testing.T) {
	base := t.TempDir()
	allowed := filepath.Join(base, "raw")
	os.MkdirAll(allowed, 0o755)
	cfgDir := filepath.Join(base, "cfg")
	os.MkdirAll(cfgDir, 0o755)
	t.Setenv("RMCLIP_HELPER_CONFIG_DIR", cfgDir)
	cfg, _ := json.Marshal(Config{Allowed: []string{allowed}})
	os.WriteFile(filepath.Join(cfgDir, "config.json"), cfg, 0o644)

	var in bytes.Buffer
	writeMessage(&in, request{ID: 1, Op: "status"})
	writeMessage(&in, request{ID: 2, Op: "makeDir", Folder: allowed, Name: "clip"})
	var out bytes.Buffer
	if err := serve(&in, &out); err != nil {
		t.Fatal(err)
	}
	var r1, r2 response
	b1, _ := readMessage(&out)
	json.Unmarshal(b1, &r1)
	b2, _ := readMessage(&out)
	json.Unmarshal(b2, &r2)
	if !r1.OK || r1.ID != 1 || r1.Version != version || len(r1.Allowed) != 1 {
		t.Fatalf("status: %+v", r1)
	}
	if !r2.OK || r2.Dir == "" {
		t.Fatalf("makeDir: %+v", r2)
	}

	in.Reset()
	out.Reset()
	writeMessage(&in, request{ID: 3, Op: "write", Dir: r2.Dir, Path: "clip.md", Data: base64.StdEncoding.EncodeToString([]byte("# hi"))})
	writeMessage(&in, request{ID: 4, Op: "write", Dir: r2.Dir, Path: "../evil.md", Data: ""})
	writeMessage(&in, request{ID: 5, Op: "nope"})
	serve(&in, &out)
	for _, want := range []struct {
		id int
		ok bool
	}{{3, true}, {4, false}, {5, false}} {
		var r response
		b, _ := readMessage(&out)
		json.Unmarshal(b, &r)
		if r.ID != want.id || r.OK != want.ok {
			t.Errorf("response %+v, want id %d ok %v", r, want.id, want.ok)
		}
	}
	if b, _ := os.ReadFile(filepath.Join(r2.Dir, "clip.md")); string(b) != "# hi" {
		t.Fatalf("clip.md = %q", b)
	}
}

func TestServeWithoutConfigExplainsInstall(t *testing.T) {
	t.Setenv("RMCLIP_HELPER_CONFIG_DIR", t.TempDir())
	var in, out bytes.Buffer
	writeMessage(&in, request{ID: 1, Op: "status"})
	serve(&in, &out)
	var r response
	b, _ := readMessage(&out)
	json.Unmarshal(b, &r)
	if r.OK || !strings.Contains(r.Error, "install --allow") {
		t.Fatalf("%+v", r)
	}
}

func TestRefusesJunctionPointingOutside(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("junctions are Windows-only")
	}
	w, root, outside := newTestWriter(t)
	link := filepath.Join(root, "junction")
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", link, outside).CombinedOutput(); err != nil {
		t.Skip("mklink failed:", err, string(out))
	}
	if _, err := w.MakeClipDir(link, "x"); err == nil {
		t.Error("a junction inside the allowed folder that points outside must be refused")
	}
	// The other way round is the supported setup: an allowed folder that is itself a junction into the vault.
	w2, err := NewWriter([]string{link})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w2.MakeClipDir(link, "ok"); err != nil {
		t.Errorf("writing through an allowed junction should work: %v", err)
	}
}

func TestLinkCannotCreateFoldersOutside(t *testing.T) {
	w, root, outside := newTestWriter(t)
	link := filepath.Join(root, "link")
	var err error
	if runtime.GOOS == "windows" {
		var out []byte
		out, err = exec.Command("cmd", "/c", "mklink", "/J", link, outside).CombinedOutput()
		if err != nil {
			t.Skip("mklink failed:", err, string(out))
		}
	} else if err = os.Symlink(outside, link); err != nil {
		t.Skip("symlink failed:", err)
	}
	if _, err := w.MakeClipDir(filepath.Join(link, "new", "deeper"), "x"); err == nil {
		t.Error("must be refused")
	}
	if _, err := os.Stat(filepath.Join(outside, "new")); !os.IsNotExist(err) {
		t.Error("no folder may be created outside the allowed folder, even when the request is refused")
	}
}

func TestRefusesDeviceNamesAndRunnableFiles(t *testing.T) {
	w, root, _ := newTestWriter(t)
	dir, err := w.MakeClipDir(root, "clip")
	if err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"NUL.md", "con.png", "images/COM1.jpg", "run.bat", "x.exe", "a.lnk", "noext", "x.md.cmd"} {
		if _, err := w.WriteFile(dir, rel, []byte("x")); err == nil {
			t.Errorf("WriteFile(%q) should be refused", rel)
		}
	}
	if _, err := w.MakeClipDir(root, "NUL"); err == nil {
		t.Error("MakeClipDir(NUL) should be refused")
	}
	for _, ok := range []string{"clip.md", "source.html", "My Page.pdf", "book.epub", "images/img-001.JPG"} {
		if _, err := w.WriteFile(dir, ok, []byte("x")); err != nil {
			t.Errorf("WriteFile(%q): %v", ok, err)
		}
	}
}

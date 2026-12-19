// rmclip-helper: saves clips from the "reMarkable Web Clipper" Firefox extension into folders on disk.
//
// Firefox starts it through native messaging (stdin/stdout, 4-byte length + JSON) only for this
// extension. It never uses the network and writes only inside the allowed folders in its config file.
//
// Commands for you:
//
//	rmclip-helper install --allow <folder> [--allow <folder>…]   register with Firefox for this user
//	rmclip-helper uninstall                                       remove the registration and config
//	rmclip-helper status                                          show the current setup
//go:debug winsymlink=0

// winsymlink=0 above: make filepath.EvalSymlinks follow Windows junctions (mklink /J) again (Go 1.23+
// stopped), so a junction inside an allowed folder that points outside it is caught.
package main

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

const version = "0.1.0"

// Firefox can send up to 4 GB; clip files are far smaller. Refuse anything silly.
const maxMessage = 64 << 20

type request struct {
	ID     int    `json:"id"`
	Op     string `json:"op"`
	Folder string `json:"folder,omitempty"`
	Name   string `json:"name,omitempty"`
	Dir    string `json:"dir,omitempty"`
	Path   string `json:"path,omitempty"`
	Data   string `json:"data,omitempty"` // base64
}

type response struct {
	ID      int      `json:"id"`
	OK      bool     `json:"ok"`
	Error   string   `json:"error,omitempty"`
	Version string   `json:"version,omitempty"`
	Allowed []string `json:"allowed,omitempty"`
	Dir     string   `json:"dir,omitempty"`
	Path    string   `json:"path,omitempty"`
}

func readMessage(r io.Reader) ([]byte, error) {
	var n uint32
	if err := binary.Read(r, binary.LittleEndian, &n); err != nil {
		return nil, err
	}
	if n > maxMessage {
		return nil, fmt.Errorf("message too large (%d bytes)", n)
	}
	buf := make([]byte, n)
	_, err := io.ReadFull(r, buf)
	return buf, err
}

func writeMessage(w io.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if err := binary.Write(w, binary.LittleEndian, uint32(len(b))); err != nil {
		return err
	}
	_, err = w.Write(b)
	return err
}

func handle(w *Writer, cfgErr error, cfg *Config, req request) response {
	res := response{ID: req.ID}
	fail := func(err error) response {
		res.OK = false
		res.Error = err.Error()
		return res
	}
	if req.Op == "status" {
		res.Version = version
		if cfg != nil {
			res.Allowed = cfg.Allowed
		}
		if cfgErr != nil {
			return fail(cfgErr)
		}
		res.OK = true
		return res
	}
	if cfgErr != nil {
		return fail(cfgErr)
	}
	switch req.Op {
	case "makeDir":
		dir, err := w.MakeClipDir(req.Folder, req.Name)
		if err != nil {
			return fail(err)
		}
		res.OK, res.Dir = true, dir
	case "write":
		data, err := base64.StdEncoding.DecodeString(req.Data)
		if err != nil {
			return fail(errors.New("file data is not valid base64"))
		}
		p, err := w.WriteFile(req.Dir, req.Path, data)
		if err != nil {
			return fail(err)
		}
		res.OK, res.Path = true, p
	default:
		return fail(fmt.Errorf("unknown operation %q", req.Op))
	}
	return res
}

// serve answers messages until Firefox closes stdin.
func serve(in io.Reader, out io.Writer) error {
	cfg, cfgErr := LoadConfig()
	var w *Writer
	if cfgErr == nil {
		w, cfgErr = NewWriter(cfg.Allowed)
	}
	for {
		msg, err := readMessage(in)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		var req request
		if err := json.Unmarshal(msg, &req); err != nil {
			if err := writeMessage(out, response{Error: "invalid JSON"}); err != nil {
				return err
			}
			continue
		}
		if err := writeMessage(out, handle(w, cfgErr, cfg, req)); err != nil {
			return err
		}
	}
}

func usage() {
	fmt.Print(`rmclip-helper ` + version + ` saves clips from the reMarkable Web Clipper Firefox extension.

Usage:
  rmclip-helper install --allow <folder> [--allow <folder> ...]
      Registers the helper with Firefox for the current user and sets the folders it may write in.
      Run it again to change the folders.
  rmclip-helper uninstall
      Removes the Firefox registration and the config file.
  rmclip-helper status
      Shows where the helper is registered and which folders are allowed.

Firefox starts the helper by itself; you don't need to run it to clip.
`)
}

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		usage()
		return
	}
	var err error
	switch args[0] {
	case "install":
		err = cmdInstall(args[1:])
	case "uninstall":
		err = cmdUninstall()
	case "status":
		err = cmdStatus()
	case "help", "-h", "--help":
		usage()
	default:
		// Firefox runs the host with the manifest path and the extension ID as arguments.
		if strings.HasSuffix(strings.ToLower(args[0]), ".json") || len(args) >= 2 {
			err = serve(os.Stdin, os.Stdout)
		} else {
			usage()
			os.Exit(2)
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

package veneer_test

import (
	"context"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestIndependentGoRelease(t *testing.T) {
	root := t.TempDir()
	repo := filepath.Join(root, "repository")
	consumer := filepath.Join(root, "consumer")
	for _, dir := range []string{repo, consumer} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.CopyFS(filepath.Join(repo, "go"), os.DirFS("..")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(consumer, "main.go"), `package main
import "github.com/ember-workbench/veneer/go/veneer"
func main() {
 if _, err := veneer.NewClient(veneer.Config{}); err != nil { panic(err) }
}`)
	runCommand(t, repo, nil, "git", "init", "--quiet", "--template=")
	runCommand(t, repo, nil, "git", "add", "go")
	gitCommit(t, repo, "Go adapter")
	commit := runCommand(t, repo, nil, "git", "rev-parse", "HEAD")
	runCommand(t, repo, nil, "git", "tag", "go/v0.2.0", commit)
	if got := runCommand(t, repo, nil, "git", "rev-parse", "go/v0.2.0^{commit}"); got != commit {
		t.Fatalf("Go tag at %s; want %s", got, commit)
	}
	if tags := runCommand(t, repo, nil, "git", "tag", "--list", "v*"); tags != "" {
		t.Fatalf("Go tag matched npm filter: %s", tags)
	}
	const repository = "github.com/ember-workbench/veneer"
	cache := runCommand(t, repo, nil, "go", "env", "GOMODCACHE")
	proxy := url.URL{Scheme: "file", Path: filepath.ToSlash(filepath.Join(cache, "cache", "download"))}
	env := []string{
		"GOPATH=" + filepath.Join(root, "gopath"),
		"GOMODCACHE=" + filepath.Join(root, "modcache"),
		"GOPROXY=" + proxy.String(),
		"GONOPROXY=" + repository,
		"GOENV=off", "GOSUMDB=off", "GOWORK=off", "GOFLAGS=-modcacherw", "GOTOOLCHAIN=local",
		"GIT_ALLOW_PROTOCOL=file", "GIT_CONFIG_COUNT=1",
		"GIT_CONFIG_KEY_0=url.file://" + repo + ".insteadOf",
		"GIT_CONFIG_VALUE_0=https://" + repository,
	}
	runCommand(t, consumer, env, "go", "mod", "init", "example.com/consumer")
	module := "github.com/ember-workbench/veneer/go"
	runCommand(t, consumer, env, "go", "get", module+"@v0.2.0")
	runCommand(t, consumer, env, "go", "mod", "tidy")
	runCommand(t, consumer, env, "go", "build", ".")
	writeFile(t, filepath.Join(repo, "package.json"), `{"private":true,"version":"99.0.0"}`)
	runCommand(t, repo, nil, "git", "add", "package.json")
	gitCommit(t, repo, "npm release")
	runCommand(t, repo, nil, "git", "tag", "v99.0.0")
	if got := runCommand(t, consumer, env, "go", "list", "-m", "-f", "{{.Version}}", module+"@latest"); got != "v0.2.0" {
		t.Fatalf("npm release changed Go version: %s", got)
	}
	if got := runCommand(t, repo, nil, "git", "tag", "--list", "go/v*"); got != "go/v0.2.0" {
		t.Fatalf("unexpected Go tags: %s", got)
	}
	workflow, err := os.ReadFile("../../.github/workflows/release.yml")
	if err != nil {
		t.Fatal(err)
	}
	filter := regexp.MustCompile(`(?m)^on:\r?\n  push:\r?\n    branches: \[main\]\r?\n    tags: \['(v\*)'\][ \t\r]*$`)
	match := filter.FindStringSubmatch(string(workflow))
	if match == nil {
		t.Fatal("generated npm workflow does not use the v* filter on push")
	}
	if got := runCommand(t, repo, nil, "git", "tag", "--list", match[1]); got != "v99.0.0" {
		t.Fatalf("unexpected tags for npm workflow: %s", got)
	}
}

func gitCommit(t *testing.T, repo, message string) {
	t.Helper()
	runCommand(t, repo, nil, "git", "-c", "user.name=Veneer Test", "-c", "user.email=veneer@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", message)
}

func writeFile(t *testing.T, name, content string) {
	t.Helper()
	if err := os.WriteFile(name, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func runCommand(t *testing.T, dir string, env []string, name string, args ...string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	command := exec.CommandContext(ctx, name, args...)
	command.Dir = dir
	for _, entry := range os.Environ() {
		if !strings.HasPrefix(entry, "GIT_") {
			command.Env = append(command.Env, entry)
		}
	}
	command.Env = append(command.Env, "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_SYSTEM="+os.DevNull)
	command.Env = append(command.Env, env...)
	out, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("%s %v: %v\n%s", name, args, err, out)
	}
	return strings.TrimSpace(string(out))
}

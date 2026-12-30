package veneer

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"sync"
)

var errInvalidFunctionSchema = errors.New("veneer: invalid function schema")

var functionName = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z][a-z0-9]*)*$`)

type runtimeKind string

const (
	runtimeGo runtimeKind = "host"
	runtimeJS runtimeKind = "js"
)

type functionEntry struct {
	Schema
	Name       string      `json:"name"`
	Runtime    runtimeKind `json:"runtime"`
	handler    Handler
	validators functionValidators
}

// Registry stores function declarations. Register functions before serving requests.
type Registry struct {
	mutex   sync.RWMutex
	entries map[string]functionEntry
}

// NewRegistry creates an independent registry. Pass nil for a Go-only registry.
func NewRegistry(jsManifest []byte) (*Registry, error) {
	reg := &Registry{entries: make(map[string]functionEntry)}
	if jsManifest != nil {
		if err := readManifest(jsManifest, reg); err != nil {
			return nil, err
		}
	}
	return reg, nil
}

// Register adds a Go function with a unique kebab-case wire name.
func (reg *Registry) Register(name string, schema Schema, handler Handler) error {
	if !functionName.MatchString(name) || handler == nil {
		return errors.New("veneer: invalid function declaration")
	}
	checked, err := copySchema(schema)
	if err != nil {
		return err
	}
	validators, err := compileSchema(checked)
	if err != nil {
		return errInvalidFunctionSchema
	}
	return reg.add(functionEntry{
		Schema: checked, Name: name, Runtime: runtimeGo, handler: handler, validators: validators,
	})
}

func copySchema(schema Schema) (Schema, error) {
	var checked Schema
	data, err := json.Marshal(schema)
	if err != nil {
		return checked, errors.New("veneer: schema must contain JSON values")
	}
	if err := json.Unmarshal(data, &checked); err != nil {
		return checked, errInvalidFunctionSchema
	}
	return checked, nil
}

func (reg *Registry) add(entry functionEntry) error {
	reg.mutex.Lock()
	defer reg.mutex.Unlock()
	if _, exists := reg.entries[entry.Name]; exists {
		return fmt.Errorf("veneer: duplicate function %q", entry.Name)
	}
	if reg.entries == nil {
		reg.entries = make(map[string]functionEntry)
	}
	reg.entries[entry.Name] = entry
	return nil
}

func (reg *Registry) lookup(name string) (functionEntry, bool) {
	reg.mutex.RLock()
	defer reg.mutex.RUnlock()
	entry, ok := reg.entries[name]
	return entry, ok
}

// Manifest exports the canonical manifest of the registry.
func (reg *Registry) Manifest() ([]byte, error) {
	reg.mutex.RLock()
	defer reg.mutex.RUnlock()
	entries := make([]map[string]any, 0, len(reg.entries))
	for _, name := range slices.Sorted(maps.Keys(reg.entries)) {
		entry := reg.entries[name]
		entries = append(entries, map[string]any{
			"name":    entry.Name,
			"runtime": entry.Runtime,
			"args":    entry.Args,
			"result":  entry.Result,
		})
	}
	var data bytes.Buffer
	enc := json.NewEncoder(&data)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	err := enc.Encode(map[string]any{"version": 1, "functions": entries})
	return data.Bytes(), err
}

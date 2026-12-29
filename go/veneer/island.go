package veneer

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
)

var islandName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_.-]*$`)

// Island returns rendered markup or the escaped props for a browser-only island.
func (client *Client) Island(request *http.Request, name string, props Props) (string, error) {
	if !islandName.MatchString(name) {
		return "", errors.New("veneer: invalid island name")
	}
	encoded, err := json.Marshal(objectOrEmpty(props))
	if err != nil {
		return "", errors.New("veneer: props must contain JSON values")
	}
	payload := struct {
		Name    string            `json:"name"`
		Props   json.RawMessage   `json:"props"`
		Headers map[string]string `json:"headers"`
	}{name, encoded, client.selectedHeaders(request)}
	var reply struct {
		Status int     `json:"status"`
		HTML   *string `json:"html"`
	}
	err = client.render(request.Context(), "/island", payload, &reply)
	if err == nil {
		if reply.Status == http.StatusOK && reply.HTML != nil {
			return *reply.HTML, nil
		}
		err = ErrUnavailable
	}
	if !client.fallback(request.Context(), "island", err) {
		return "", err
	}
	return `<div data-veneer-island="` + name + `">` +
		`<script type="application/json" data-veneer-props>` + string(encoded) + `</script>` +
		`<div data-veneer-root></div></div>`, nil
}

package veneer

import (
	"bytes"
	"html"
	"html/template"
	"strings"
)

var pageTemplate = template.Must(template.New("page").Funcs(template.FuncMap{
	"attr": documentAttr,
}).Parse(`<!DOCTYPE html>
<html{{if .Lang}} {{attr "lang" .Lang}}{{end}}>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
{{with .Head}}    {{.}}
{{end}}{{range .Styles}}    <link rel="stylesheet" {{attr "href" .}}>
{{end}}{{range .Scripts}}    <script type="module" {{attr "src" .}}></script>
{{end}}{{with .ExtraHead}}    {{.}}
{{end}}  </head>
  <body>{{if .RootID}}<div {{attr "id" .RootID}}>{{end}}{{.Body -}}
    {{if .RootID}}</div>{{end -}}
    <script type="application/json" id="veneer-state">{{.State}}</script>{{.ExtraBody}}</body>
</html>
`))

var documentEntities = strings.NewReplacer("&#34;", "&quot;", "&#39;", "'")

func documentAttr(name, value string) template.HTMLAttr {
	return template.HTMLAttr(name + `="` + documentEntities.Replace(html.EscapeString(value)) + `"`)
}

func (client *Client) document(head, body string, state []byte) ([]byte, error) {
	assets := client.cfg.Assets
	data := struct {
		Lang, RootID         string
		Styles, Scripts      []string
		Head, Body           template.HTML
		ExtraHead, ExtraBody template.HTML
		State                template.JS
	}{
		Lang:      client.cfg.Lang,
		RootID:    client.cfg.RootID,
		Styles:    assets.Styles,
		Scripts:   assets.Scripts,
		Head:      template.HTML(head),
		Body:      template.HTML(body),
		ExtraHead: template.HTML(assets.Head),
		ExtraBody: template.HTML(assets.Body),
		State:     template.JS(state),
	}
	var rendered bytes.Buffer
	if err := pageTemplate.Execute(&rendered, data); err != nil {
		return nil, err
	}
	return rendered.Bytes(), nil
}

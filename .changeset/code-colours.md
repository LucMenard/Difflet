---
"leafdiff": minor
---

Code in the diff is now coloured like in an editor (keywords, property names, strings, numbers, comments, punctuation), with the language picked from the file extension: YAML, HCL (.tofu, .tf, .hcl), JSON, C#, Python, Bash, PowerShell and Markdown, and Helm's Go templates (.tpl) as YAML with their `{{ … }}` actions picked out. Added and removed lines keep their green or red background. A Markdown file has a **Source / Rendered** switch on its header: Rendered shows it formatted, with added text tinted and removed text struck through. **Settings › Code colours** turns colouring off, chooses Standard or Soft colours, renders Markdown by default, and maps your own extensions to a language.

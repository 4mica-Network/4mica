---
"@4mica/cli": patch
---

`4mica init --name` turns the name into a valid package name, as the prompt
already did. A quote in it used to break `package.json` halfway through
scaffolding, and `../app` created the project outside the current directory.

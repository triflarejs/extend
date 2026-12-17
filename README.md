<div align="center">

<p><img src="https://github.com/triflarejs/extend/raw/refs/heads/alpha/assets/icon.svg" alt="Triflare Extend" width="96" height="96"></p>

# Triflare Extend

![](https://img.shields.io/github/v/release/triflarejs/extend)
![](https://img.shields.io/github/issues/triflarejs/extend)
![](https://img.shields.io/github/issues-pr/triflarejs/extend)
![](https://github.com/triflarejs/extend/actions/workflows/ci.yml/badge.svg)

_Build, test, and ship TurboWarp extensions._

</div>

## Why

Large JavaScript projects are usually multiple files. TurboWarp extensions should be the same, but they aren't.

## Features

- **Use modules to build extensions:** With Triflare Extend, you can use JavaScript modules to build your TurboWarp extension, instead of keeping your entire codebase in one file.
- **For larger projects:** The larger your project gets, the harder it gets to maintain because it's all in one file. Triflare Extend builds your extension from multiple files instead.
- **Feature parity:** Triflare Extend has the same features as TurboWarp's vanilla extension system, including the development server.
- **Was it built with Extend?** Extensions built with Triflare Extend are almost identical to extensions that weren't.

## Install

```sh
npm install -g @triflarejs/extend
```

## Usage

Run `extend` with no command to see help. Run `extend build` to build your extension.

```sh
$ extend init
> Creating your extension project
* Created
  -------------------
  extend.yml
  package.json
  README.md
  src/index.js
  src/blocks/hello.js
+ All set! Your new project is ready in /path/to/project.

$ extend build
+ Done! Your extension is ready at /path/to/project/dist/extension.js.
  1 file · 0 errors · 0 warnings

$ extend pack
+ Done! Your project is ready to share at /path/to/project/dist/my-extension.tar.gz.
  5 files · 0 errors · 0 warnings
```

Helpful options:

- `extend publish --bump patch` (or `minor` / `major`) bumps `version` in `extend.yml` after a successful publish.
- `extend validate --strict` makes warnings fail the check.
- `extend doctor --remote` also checks the namespace, extension, and version on the marketplace.
- `extend pack --dry-run` lists the files and sizes without writing an archive.
- `extend open` opens the extension page on the marketplace; add `--print` to print the link only.

Global flags:

- `--help` shows every command; `extend <command> --help` shows one command.
- `--json` emits NDJSON events for scripts and tools. Logs and summaries include a `meta` object with
  structured data such as the published version, file list, or check results.
- `--quiet` shows only warnings and errors.
- `--verbose` adds debug details.
- `--no-color` turns off terminal colors.

## Compatibility

| Runtime  | Supported     |
| -------- | ------------- |
| Node.js  | v26.13+       |
| Deno     | Not supported |
| Bun      | Not supported |
| CommonJS | Not supported |

## Part of Triflare

Triflare Extend is part of [Triflare](https://github.com/triflarejs), building TypeScript tools for developers. See the [other products](https://github.com/triflarejs).

## Contributing

1. Fork and clone the repo
2. Install dependencies and run the checks:

   ```sh
   npm install
   npm run check   # lint, format and types
   npm test        # unit tests
   ```

3. Open a pull request against `alpha`

#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// mullion build <entry.tsx> -o <binary>
//
// Three stages: type-check the app against the dialect, lower TSX to TS, then
// hand the result to scriptc. The type-check is not a formality — it is where
// the amendments are enforced, so an app that violates the dialect fails here
// with a caret under the offending prop instead of misbehaving at runtime.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { Diag, Lowerer, alias } from "./lower.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const RUNTIME = path.join(REPO, "runtime");

/** Where the runtime's own ambient types live. The runtime uses `process` and
 *  `node:fs`, so its type environment is @types/node — but TypeScript looks for
 *  ambient packages under the *current directory*, which for an app in another
 *  repository is that repository, not this one. The roots are pinned to the
 *  toolchain instead, found by walking up from the compiler the way `npm`
 *  hoisting would place them, so a consumer installs types only for what it
 *  uses itself. */
function typeRoot(): string {
  let dir = HERE;
  for (;;) {
    const candidate = path.join(dir, "node_modules", "@types");
    if (fs.existsSync(path.join(candidate, "node"))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) fail("@types/node not found next to the compiler; run npm install in the mullion checkout");
    dir = parent;
  }
}

const COMPILER_OPTIONS: ts.CompilerOptions = {
  typeRoots: [typeRoot()],
  types: ["node"],
  strict: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  jsx: ts.JsxEmit.Preserve,
  noUncheckedIndexedAccess: true,
  skipLibCheck: true,
  noEmit: true,
  // Apps may import their own .ts modules by full name, as Node's type stripping requires.
  allowImportingTsExtensions: true
};

function fail(message: string): never {
  process.stderr.write("mullion: " + message + "\n");
  process.exit(1);
  throw new Error(message);
}

function formatDiagnostics(diags: readonly ts.Diagnostic[]): string {
  return ts.formatDiagnosticsWithColorAndContext(diags, {
    getCurrentDirectory: () => process.cwd(),
    getCanonicalFileName: (n) => n,
    getNewLine: () => "\n"
  });
}

/** Sources belonging to the app, i.e. everything the entry pulls in that is not
 *  the runtime or a lib file. Runtime modules are already plain TS and are
 *  compiled by scriptc directly from their real location. */
function appSources(program: ts.Program, appDir: string): ts.SourceFile[] {
  return program.getSourceFiles().filter((sf) => {
    if (sf.isDeclarationFile) return false;
    const rel = path.relative(appDir, sf.fileName);
    return !rel.startsWith("..") && !path.isAbsolute(rel);
  });
}

function importDeclaration(names: string[], specifier: string): ts.Statement {
  const f = ts.factory;
  return f.createImportDeclaration(undefined,
    f.createImportClause(false, undefined,
      f.createNamedImports(names.sort().map((n) =>
        // `import { text as mu$text }` — the alias is what generated code refers
        // to, so a helper can never collide with a name the app itself imports.
        f.createImportSpecifier(false, f.createIdentifier(n),
                                f.createIdentifier(alias(n)))))),
    f.createStringLiteral(specifier), undefined);
}

/** Re-points a relative import so it still resolves from the generated file. */
function rebaseImport(st: ts.Statement, sourceFile: string, outPath: string, appDir: string): ts.Statement {
  if (!ts.isImportDeclaration(st)) return st;
  const spec = st.moduleSpecifier;
  if (!ts.isStringLiteral(spec)) return st;
  const text = spec.text;
  if (!text.startsWith(".")) return st;

  const resolved = path.resolve(path.dirname(sourceFile), text);
  const rel = path.relative(appDir, resolved);
  // Inside the app: the sibling is generated too, so the specifier still holds.
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) return st;

  let next = path.relative(path.dirname(outPath), resolved).split(path.sep).join("/");
  if (!next.startsWith(".")) next = "./" + next;
  return ts.factory.updateImportDeclaration(st, st.modifiers, st.importClause,
    ts.factory.createStringLiteral(next), st.attributes);
}

function build(entry: string, output: string, extraArgs: string[]): void {
  const entryPath = path.resolve(entry);
  if (!fs.existsSync(entryPath)) fail(`no such entry: ${entry}`);
  const appDir = path.dirname(entryPath);

  const roots = [entryPath, path.join(RUNTIME, "jsx.d.ts")];
  const program = ts.createProgram(roots, COMPILER_OPTIONS);

  const diags = [
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics()
  ];
  if (diags.length > 0) {
    process.stderr.write(formatDiagnostics(diags));
    fail(`${diags.length} type error${diags.length === 1 ? "" : "s"} in the app`);
  }

  const checker = program.getTypeChecker();
  const outDir = path.join(appDir, ".mullion");
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  // scriptc compiles only ES modules and takes the module kind from the
  // nearest package.json. An app inside a "type": "commonjs" package (an
  // Electron app being ported, say) would otherwise be refused.
  fs.writeFileSync(path.join(outDir, "package.json"), '{ "type": "module" }\n');

  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  let generatedEntry = "";

  for (const sf of appSources(program, appDir)) {
    const rel = path.relative(appDir, sf.fileName);
    const outPath = path.join(outDir, rel.replace(/\.tsx$/, ".ts"));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });

    const lowerer = new Lowerer(checker);
    let transformed: ts.SourceFile;
    try {
      transformed = lowerer.transform(sf);
    } catch (e) {
      if (e instanceof Diag) {
        const { line, character } = sf.getLineAndCharacterOfPosition(e.node.getStart(sf));
        fail(`${sf.fileName}:${line + 1}:${character + 1} - ${e.message}`);
      }
      throw e;
    }

    // The runtime lives outside the generated tree, so the import specifier is
    // relative to the generated file, not to the source it came from.
    const toRuntime = path.relative(path.dirname(outPath), RUNTIME).split(path.sep).join("/");
    const prelude: ts.Statement[] = [];
    if (lowerer.usedElements.size > 0) {
      prelude.push(importDeclaration([...lowerer.usedElements], `${toRuntime}/elements.js`));
    }
    if (lowerer.usedDom.size > 0) {
      prelude.push(importDeclaration([...lowerer.usedDom], `${toRuntime}/dom.js`));
    }

    // Generated files sit one directory deeper than their sources, so any
    // relative import that escapes the app directory has to be re-based.
    const rebased = transformed.statements.map((st) => rebaseImport(st, sf.fileName, outPath, appDir));
    const withPrelude = ts.factory.updateSourceFile(transformed, [...prelude, ...rebased]);
    let code = printer.printFile(withPrelude);
    // Sibling app modules keep their relative specifiers; only the extension
    // changes, because a .tsx module is imported as ".js" under NodeNext.
    code = "// generated by mullion from " + rel + " — do not edit\n" + code;
    fs.writeFileSync(outPath, code);
    if (sf.fileName === entryPath) generatedEntry = outPath;
  }

  if (generatedEntry === "") fail("entry did not produce generated output");

  const scriptc = process.env["MULLION_SCRIPTC"] ??
    path.join(REPO, "node_modules", ".bin", "scriptc");
  const runner = path.join(REPO, "scripts", "run-scriptc.sh");
  const args = ["build", generatedEntry, "--ffi", path.join(RUNTIME, "ffi.json"),
                "-o", path.resolve(output), ...extraArgs];
  try {
    execFileSync(runner, [scriptc, ...args], { stdio: "inherit", cwd: REPO });
  } catch {
    fail("scriptc build failed");
  }
}

const argv = process.argv.slice(2);
if (argv.length === 0 || argv[0] !== "build") {
  process.stdout.write("usage: mullion build <entry.tsx> -o <output> [scriptc args...]\n");
  process.exit(argv.length === 0 ? 1 : 0);
}
const entryArg = argv[1];
if (entryArg === undefined) fail("missing entry file");
const oIndex = argv.indexOf("-o");
if (oIndex < 0 || argv[oIndex + 1] === undefined) fail("missing -o <output>");
const rest = argv.slice(2).filter((_v: string, i: number) => i !== oIndex - 2 && i !== oIndex - 1);
build(entryArg, argv[oIndex + 1]!, rest);

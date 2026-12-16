#!/usr/bin/env node
/*
 * Publica una versión nueva de TROPSIQ.
 *
 *   npm run release -- 2.1.0 "Qué cambió en esta versión"
 *   npm run release -- 2.1.0 "Notas" --dry     (compila, pero no publica)
 *
 * Pasos: cambia el número de versión, compila y firma el instalador,
 * genera latest.json, guarda los cambios en git y crea el Release en GitHub.
 * Los programas ya instalados verán la versión nueva la próxima vez que se abran.
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// El repositorio y la clave conservan el nombre anterior: los programas instalados
// buscan las actualizaciones en esa URL y verifican la firma con esa clave.
const REPO = 'ramosum24-crypto/canchatag';
const KEY = join(homedir(), '.tauri', 'canchatag.key');
const PRODUCT = JSON.parse(readFileSync(fileURLToPath(new URL('../src-tauri/tauri.conf.json', import.meta.url)), 'utf8')).productName;
const root = fileURLToPath(new URL('..', import.meta.url));
const r = (...p) => join(root, ...p);

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const [version, notes = ''] = args.filter((a) => a !== '--dry');

const fail = (msg) => { console.error(`\n✖ ${msg}\n`); process.exit(1); };
const run = (cmd, env) => execSync(cmd, { cwd: r(), stdio: 'inherit', env: { ...process.env, ...env } });

if (!/^\d+\.\d+\.\d+$/.test(version || '')) fail('Indica la versión, por ejemplo: npm run release -- 2.1.0 "Notas"');
if (!existsSync(KEY)) fail(`No se encuentra la clave de firma en ${KEY}. Sin ella las actualizaciones no funcionan.`);

const pkg = JSON.parse(readFileSync(r('package.json'), 'utf8'));
const cmp = (a, b) => a.split('.').map(Number).reduce((acc, n, i) => acc || n - b.split('.').map(Number)[i], 0);
if (cmp(version, pkg.version) <= 0) fail(`La versión debe ser mayor que la actual (${pkg.version}).`);

// 1. Número de versión
pkg.version = version;
writeFileSync(r('package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
const cargo = r('src-tauri', 'Cargo.toml');
writeFileSync(cargo, readFileSync(cargo, 'utf8').replace(/^version = ".*"$/m, `version = "${version}"`));
console.log(`\n▶ Versión ${version}`);

// 2. Compilar y firmar
// En Windows se preparan antes las rutas del compilador de Visual Studio (ver msvc-env.ps1).
const buildCmd = process.platform === 'win32'
  ? 'powershell -NoProfile -ExecutionPolicy Bypass -Command ". .\\scripts\\msvc-env.ps1; npx tauri build; exit $LASTEXITCODE"'
  : 'npx tauri build';
run(buildCmd, {
  TAURI_SIGNING_PRIVATE_KEY: readFileSync(KEY, 'utf8'),
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '',
});

const exeName = `${PRODUCT}_${version}_x64-setup.exe`;
const exe = r('src-tauri', 'target', 'release', 'bundle', 'nsis', exeName);
if (!existsSync(exe) || !existsSync(`${exe}.sig`)) fail(`No se generó ${exeName} o su firma (.sig).`);

// 3. latest.json: lo que consultan los programas instalados
const assetName = exeName; // GitHub conserva el nombre: no lleva espacios
const latest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      signature: readFileSync(`${exe}.sig`, 'utf8').trim(),
      url: `https://github.com/${REPO}/releases/download/v${version}/${assetName}`,
    },
  },
};
const latestPath = r('src-tauri', 'target', 'release', 'bundle', 'latest.json');
writeFileSync(latestPath, JSON.stringify(latest, null, 2));
console.log(`\n✔ Instalador: ${exe}`);

if (dry) { console.log('\n(--dry) No se publicó nada.\n'); process.exit(0); }

// 4. Guardar el código y publicar el Release
run(`git add -A && git commit -m "Versión ${version}" && git push`);
const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
run(`gh release create v${version} --repo ${REPO} --title ${q(`${PRODUCT} ${version}`)} --notes ${q(notes || `Versión ${version}`)} ${q(exe)} ${q(latestPath)}`);
console.log(`\n✔ Publicada la versión ${version}. Los programas instalados la verán al abrirse.\n`);

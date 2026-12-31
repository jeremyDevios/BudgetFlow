#!/usr/bin/env node
/**
 * Hook Claude Code (événement Stop) : non-régression base de données.
 *
 * Si des fichiers touchant aux données (web ou iOS) diffèrent de HEAD, lance les
 * tests concernés et affiche le verdict. Un échec renvoie la main à Claude.
 * Un test qui ne peut pas tourner donne « INCOMPLÈTE », jamais « aucune régression ».
 *
 * Lancement manuel : npm run test:regression
 */
const { execFileSync, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const IOS = path.join(ROOT, "iOS", "BudgetFlowIOS");
const CACHE = path.join(ROOT, ".git", "db-regression-verified");
const RULES_TEST = "scripts/test-firestore-rules.js";
const manual = process.argv.includes("--force");

const WEB_PATHS = /^(firestore\.(rules|indexes\.json)$|firebase\.json$|scripts\/test-firestore-rules\.js$|src\/(types|app\/api)\/|src\/lib\/(firebase\w*|\w+Service|validation)\.ts$)/;
const WEB_CONTENT = /from ['"](firebase(-admin)?(\/[\w-]+)?|@\/lib\/(firebase\w*|\w+Service))['"]/;
const IOS_CONTENT = /import (Firebase\w*|SwiftData)|@Model\b|\bFirestore\b|FirebaseManager|Sync(Service|Coordinator)/;

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** Fichiers modifiés, supprimés ou nouveaux par rapport à HEAD. */
function changedFiles(cwd) {
  if (!fs.existsSync(path.join(cwd, ".git"))) return [];
  const tracked = git(cwd, ["diff", "--name-only", "--no-renames", "-z", "HEAD"]);
  const untracked = git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return (tracked + untracked).split("\0").filter(Boolean);
}

function read(cwd, file) {
  const full = path.join(cwd, file);
  if (fs.existsSync(full)) return fs.readFileSync(full, "utf8");
  try {
    return git(cwd, ["show", `HEAD:${file}`]); // fichier supprimé
  } catch {
    return "";
  }
}

function isWebData(file) {
  if (WEB_PATHS.test(file)) return true;
  return /^src\/(?!__tests__).*\.tsx?$/.test(file) && WEB_CONTENT.test(read(ROOT, file));
}

function isIosData(file) {
  if (/\.xcdatamodel|GoogleService-Info\.plist$/.test(file)) return true;
  return file.endsWith(".swift") && !/Tests\//.test(file) && IOS_CONTENT.test(read(IOS, file));
}

function hasJava() {
  return spawnSync("java", ["-version"]).status === 0;
}

function simulatorId() {
  const out = spawnSync("xcrun", ["simctl", "list", "devices", "available", "-j"], { encoding: "utf8" });
  if (out.status !== 0) return null;
  const phones = Object.entries(JSON.parse(out.stdout).devices)
    .filter(([runtime]) => runtime.includes("iOS"))
    .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
    .flatMap(([, devices]) => devices)
    .filter((d) => d.name.startsWith("iPhone"));
  return (phones.find((d) => d.state === "Booted") || phones[0])?.udid ?? null;
}

const results = [];

function run(label, command, args, cwd = ROOT) {
  const out = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const ok = out.status === 0;
  const lines = `${out.stdout || ""}\n${out.stderr || ""}`.split("\n");
  const failures = lines.filter((l) => /✕|✗|●|error:|\bfailed\b|FAIL/.test(l)).slice(0, 30);
  results.push({
    label,
    status: ok ? "ok" : "échec",
    detail: ok ? "" : (failures.length ? failures : lines.slice(-30)).join("\n"),
  });
}

function skip(label, why) {
  results.push({ label, status: "non exécuté", detail: why });
}

function runRulesTests() {
  if (!hasJava()) {
    skip("Règles Firestore", "Java absent : l'émulateur ne peut pas démarrer (brew install openjdk)");
    return;
  }
  const emulate = (script) => ["firebase", "emulators:exec", "--only", "firestore", `node ${script}`];
  run("Règles Firestore", "npx", emulate(RULES_TEST));

  // Les tests de la version précédente (HEAD), rejoués contre les règles actuelles.
  const baseline = "scripts/.baseline-rules-test.js";
  let previous;
  try {
    previous = git(ROOT, ["show", `HEAD:${RULES_TEST}`]);
  } catch {
    return;
  }
  if (previous === read(ROOT, RULES_TEST)) return;
  fs.writeFileSync(path.join(ROOT, baseline), previous);
  try {
    run("Règles Firestore (tests de la version précédente)", "npx", emulate(baseline));
  } finally {
    fs.rmSync(path.join(ROOT, baseline), { force: true });
  }
}

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function main() {
  let input = {};
  if (!process.stdin.isTTY && !manual) {
    try {
      input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
    } catch {
      input = {};
    }
  }

  const web = changedFiles(ROOT).filter(isWebData);
  const ios = changedFiles(IOS).filter(isIosData);
  if (!web.length && !ios.length && !manual) return;

  // Ne pas relancer si rien n'a changé depuis le dernier passage sans échec.
  const hash = createHash("sha256").update(String(hasJava()));
  for (const [cwd, files] of [[ROOT, web], [IOS, ios]]) {
    for (const file of files) hash.update(file).update(read(cwd, file));
  }
  const fingerprint = hash.digest("hex");
  if (!manual && fs.existsSync(CACHE) && fs.readFileSync(CACHE, "utf8") === fingerprint) return;

  if (web.length || manual) {
    run("Tests unitaires web (Jest)", "npm", ["test", "--silent"]);
    runRulesTests();
  }
  if (ios.length || (manual && fs.existsSync(IOS))) {
    const id = simulatorId();
    if (!id) skip("Tests unitaires iOS", "aucun simulateur iPhone disponible");
    else {
      run("Tests unitaires iOS", "xcodebuild", [
        "-project", "BudgetFlow.xcodeproj", "-scheme", "BudgetFlow",
        "-destination", `platform=iOS Simulator,id=${id}`,
        "-only-testing:BudgetFlowTests", "-parallel-testing-enabled", "NO", "test",
      ], IOS);
    }
  }

  const failed = results.filter((r) => r.status === "échec");
  const skipped = results.filter((r) => r.status === "non exécuté");
  const summary = results
    .map((r) => `- ${r.label} : ${r.status}${r.status === "non exécuté" ? ` (${r.detail})` : ""}`)
    .join("\n");
  const scope = `Fichiers données modifiés : ${web.length} web, ${ios.length} iOS.`;

  if (failed.length) {
    const report = `❌ RÉGRESSION POSSIBLE (base de données)\n${scope}\n${summary}\n\n${failed
      .map((r) => `### ${r.label}\n${r.detail}`)
      .join("\n\n")}`;
    process.exitCode = manual ? 1 : 0;
    // Premier passage : Claude doit corriger. Second : on informe, sans boucler.
    emit(input.stop_hook_active ? { systemMessage: report } : { decision: "block", reason: report });
    return;
  }

  fs.writeFileSync(CACHE, fingerprint);
  const verdict = skipped.length
    ? "⚠️ VÉRIFICATION INCOMPLÈTE : aucun échec, mais la non-régression n'est PAS entièrement prouvée"
    : "✅ Aucune régression détectée par les tests avec les versions précédentes";
  emit({ systemMessage: `${verdict}\n${scope}\n${summary}` });
}

main();

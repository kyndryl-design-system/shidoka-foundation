/* global process */
import { promises as fs } from 'fs';
import { dirname } from 'path';

const args =
  typeof process !== 'undefined' && process.argv ? process.argv.slice(2) : [];
const DRY_RUN = args.includes('--dry-run') || args.includes('-d');
const VERBOSE = args.includes('--verbose') || args.includes('-v');

async function run() {
  const designersTokens = await readJsonIfExists('tokens/tokens.json');

  let palette,
    light,
    dark,
    unifiedTheme,
    unifiedDeprecated,
    lightDeprecated,
    darkDeprecated;

  if (designersTokens) {
    if (designersTokens['Color Palette/Color']) {
      palette = designersTokens['Color Palette/Color'];
      if (VERBOSE) console.log('Using tokens.json → "Color Palette/Color"');
    } else {
      palette = await readJsonRequired('tokens/Color Palette/Color.json');
    }

    light =
      designersTokens['Themes/Light'] ??
      designersTokens['Themes/Light.json'] ??
      null;
    dark =
      designersTokens['Themes/Dark'] ??
      designersTokens['Themes/Dark.json'] ??
      null;

    unifiedTheme =
      designersTokens['Themes/Theme'] ??
      designersTokens['Themes/Theme.json'] ??
      null;

    let sampleUnified =
      designersTokens['Themes/Theme.sample'] ??
      designersTokens['Themes/Theme.sample.json'] ??
      null;

    if (!unifiedTheme && DRY_RUN && !sampleUnified) {
      sampleUnified = await readJsonIfExists('tokens/Themes/Theme.sample.json');
    }
    if (!unifiedTheme && DRY_RUN && sampleUnified) {
      unifiedTheme = sampleUnified;
      if (VERBOSE)
        console.log('Using tokens.json → Themes/Theme.sample for dry-run');
    }

    unifiedDeprecated =
      designersTokens['Deprecated/Theme'] ??
      designersTokens['Deprecated/Theme.json'] ??
      null;

    lightDeprecated =
      designersTokens['Deprecated/Light'] ??
      designersTokens['Deprecated/Light.json'] ??
      null;

    darkDeprecated =
      designersTokens['Deprecated/Dark'] ??
      designersTokens['Deprecated/Dark.json'] ??
      null;

    if (VERBOSE) console.log('Loaded tokens from designers tokens.json');
  } else {
    palette = await readJsonRequired('tokens/Color Palette/Color.json');
    light = await readJsonIfExists('tokens/Themes/Light.json');
    dark = await readJsonIfExists('tokens/Themes/Dark.json');

    unifiedTheme = await readJsonIfExists('tokens/Themes/Theme.json');
    const sampleUnified = await readJsonIfExists(
      'tokens/Themes/Theme.sample.json'
    );
    if (!unifiedTheme && DRY_RUN && sampleUnified) {
      unifiedTheme = sampleUnified;
      if (VERBOSE)
        console.log('Using tokens/Themes/Theme.sample.json for dry-run');
    }

    unifiedDeprecated = await readJsonIfExists('tokens/Deprecated/Theme.json');
    lightDeprecated = await readJsonIfExists('tokens/Deprecated/Light.json');
    darkDeprecated = await readJsonIfExists('tokens/Deprecated/Dark.json');
  }

  const validation = validateTokens({
    palette,
    unifiedTheme,
    unifiedDeprecated,
    light,
    dark,
    lightDeprecated,
    darkDeprecated,
  });

  if (validation.errors.length) {
    console.error('Token validation errors:');
    for (const e of validation.errors) console.error('  -', e);
    if (!DRY_RUN) {
      process.exitCode = 1;
      return;
    }
    console.warn('Continuing (dry-run). Fix before merging.');
  } else if (VERBOSE) {
    console.log('Token validation passed.');
  }
  if (VERBOSE && validation.warnings.length) {
    console.warn('Validation warnings:');
    for (const w of validation.warnings) console.warn('  -', w);
  }

  // Validate density before writing anything, so an error never leaves a
  // partial write.
  const density = await resolveDensityOutputs();
  if (density.errors.length) {
    failDensity(density.errors);
    return;
  }

  await ensureDir('src/scss/variables');

  let paletteContent = ':root {\n';
  paletteContent += loopTokens({ json: palette, theme: false });
  paletteContent += '}\n';
  await writeMaybe('src/scss/variables/colorPalette.scss', paletteContent);

  let semanticContent = ':root {\n';

  if (unifiedTheme) {
    semanticContent += loopTokens({
      json: unifiedTheme,
      theme: true,
      unifiedRoot: unifiedTheme,
      resolveDarkFromUnified: true,
    });
    if (unifiedDeprecated) {
      semanticContent += loopTokens({
        json: unifiedDeprecated,
        theme: true,
        unifiedRoot: unifiedDeprecated,
        deprecated: true,
        resolveDarkFromUnified: true,
      });
    }
  } else {
    semanticContent += loopTokens({ json: light || {}, theme: true });
    if (lightDeprecated && darkDeprecated) {
      semanticContent += loopTokens({
        json: lightDeprecated,
        theme: true,
        deprecated: true,
      });
    }
  }

  semanticContent += '}\n';
  await writeMaybe('src/scss/variables/colorSemantic.scss', semanticContent);

  for (const [path, text] of density.files) await writeMaybe(path, text);

  if (VERBOSE) {
    console.log('Done.');
  }
}

function isTokenNode(n) {
  return n && typeof n === 'object' && '$type' in n && '$value' in n;
}
function isRef(v) {
  return typeof v === 'string' && v.trim().startsWith('{');
}

function cleanKey(key) {
  return String(key).toLowerCase().split(' ').join('-');
}

function cleanRefValue(token) {
  return String(token || '')
    .toLowerCase()
    .split(' ')
    .join('-')
    .split('.')
    .join('-')
    .replace(/[{}]/g, '');
}

function normalizeFinalValue(v) {
  return typeof v === 'string' ? v : String(v ?? '');
}

function getFrom(obj, keys) {
  let cur = obj;
  for (const k of keys) cur = cur?.[k];
  return cur;
}

function resolveTokenValue(node, which) {
  const v = node?.$value;
  if (typeof v === 'string') return v;

  if (v && typeof v === 'object') {
    if (v.modes && typeof v.modes === 'object') {
      return v.modes[which] ?? v.modes.light ?? '';
    }
    if ('light' in v || 'dark' in v) {
      return v[which] ?? v.light ?? '';
    }
  }

  if (node?.modes && typeof node.modes === 'object') {
    return node.modes[which] ?? node.modes.light ?? '';
  }
  if (which in (node || {})) return node[which];

  return v ?? '';
}

function formatForCss(val, prefix) {
  if (isRef(val)) {
    const ref = cleanRefValue(val);
    return `var(${prefix}-${ref})`;
  }
  return String(val);
}

function valuesDiffer(lightVal, darkVal) {
  return (
    normalizeFinalValue(lightVal).trim() !== normalizeFinalValue(darkVal).trim()
  );
}

function loopTokens(opts) {
  const {
    json,
    theme = false,
    deprecated = false,
    category = '',
    keys = [],
    unifiedRoot = null,
    resolveDarkFromUnified = false,
  } = opts;

  let content = '';

  for (const [key, value] of Object.entries(json || {})) {
    if (isTokenNode(value)) {
      const token = cleanKey(key);
      const prefix = `--kd-${value.$type}`;
      const attr = `${prefix}${category}-${token}`;

      const lightRaw = resolveTokenValue(value, 'light');

      let darkRaw = lightRaw;
      if (theme) {
        if (resolveDarkFromUnified && unifiedRoot) {
          const node = getFrom(unifiedRoot, [...keys, key]);
          darkRaw = resolveTokenValue(node ?? value, 'dark');
          if (!darkRaw) darkRaw = lightRaw;
        } else {
          const darkNode = getFrom(
            deprecated ? globalDarkDeprecated : globalDark,
            keys
          )?.[key];
          darkRaw = (darkNode && darkNode.$value) ?? lightRaw;
        }
      }

      let finalVal;

      if (theme) {
        if (isRef(lightRaw)) {
          const lightCss = formatForCss(lightRaw, prefix);
          const darkCss = formatForCss(darkRaw, prefix);
          finalVal = `light-dark(${lightCss}, ${darkCss})`;
        } else {
          finalVal = String(lightRaw);
        }
      } else if (isRef(lightRaw)) {
        finalVal = formatForCss(lightRaw, prefix);
      } else {
        finalVal = String(lightRaw);
      }

      content += `  ${attr}: ${normalizeFinalValue(finalVal)};\n`;
    } else if (value && typeof value === 'object') {
      const newKeys = [...keys, key];
      const newCategory = `${category}-${cleanKey(key)}`;
      content += loopTokens({
        json: value,
        theme,
        deprecated,
        category: newCategory,
        keys: newKeys,
        unifiedRoot,
        resolveDarkFromUnified,
      });
    }
  }

  return content;
}

let globalDark = null;
let globalDarkDeprecated = null;

async function writeMaybe(path, text) {
  if (DRY_RUN) {
    console.log(`\n--- DRY RUN: ${path} ---\n`);
    console.log(text);
    return;
  }
  await ensureDir(dirname(path));
  await fs.writeFile(path, text);
}

async function ensureDir(dir) {
  try {
    await fs.mkdir(dir, { recursive: true });
  } catch {
    // ignore errors
  }
}

async function readJsonIfExists(path) {
  try {
    const s = await fs.readFile(path, 'utf8');
    return JSON.parse(s);
  } catch {
    return null;
  }
}
async function readJsonRequired(path) {
  const s = await fs.readFile(path, 'utf8');
  return JSON.parse(s);
}

function validateTokens(files) {
  const errors = [];
  const warnings = [];

  function checkNode(pathStack, node) {
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      const path = pathStack ? `${pathStack}.${k}` : k;
      if (isTokenNode(v)) {
        if (!v.$type || typeof v.$type !== 'string')
          errors.push(`${path}: missing string '$type'`);
        if (!('$value' in v)) errors.push(`${path}: missing '$value'`);
        const val = v.$value;
        const isOkString = typeof val === 'string';
        const isOkModes =
          val &&
          typeof val === 'object' &&
          ('modes' in val || 'light' in val || 'dark' in val);
        if (!isOkString && !isOkModes) {
          warnings.push(
            `${path}: unexpected '$value' shape (expected string or light/dark/modes object)`
          );
        }
      } else if (v && typeof v === 'object') {
        checkNode(path, v);
      }
    }
  }

  try {
    checkNode('palette', files.palette);
  } catch (e) {
    errors.push('palette: ' + (e?.message || 'validation failed'));
  }

  for (const [name, obj] of [
    ['unifiedTheme', files.unifiedTheme],
    ['unifiedDeprecated', files.unifiedDeprecated],
    ['light', files.light],
    ['dark', files.dark],
    ['lightDeprecated', files.lightDeprecated],
    ['darkDeprecated', files.darkDeprecated],
  ]) {
    if (!obj) continue;
    try {
      checkNode(name, obj);
    } catch (e) {
      errors.push(`${name}: ` + (e?.message || 'validation failed'));
    }
  }

  return { errors, warnings };
}

// ---------------------------------------------------------------------------
// Density tokens (density rollout, Stage 1, task 1.2).
//
// Generates, from foundation's own token files:
//   - src/scss/variables/density.scss (document scope; @use'd by
//     variables/index.scss, so it ships inside root.css)
//   - src/scss/density.scss (standalone entry for css/density.css)
//   - src/common/density/index.ts (shadow scope; `densityStyles`)
// All outputs come from the same resolved entries, so they can't disagree.
//
// Only the Density set and the Grid gutter are generated. Component Size is
// deliberately not processed (D-008), nor Grid Offset/Width (D-014), nor the
// old "Density - Deprecated" collection (D-016).
// Everything is resolved and validated before any file (colour or density) is
// written. Any token reference that can't be resolved fails the build; no
// unresolved var() is ever written.
// ---------------------------------------------------------------------------

const DENSITY_MODES = ['comfort', 'compact', 'dense'];

const DENSITY_SET_FILES = {
  comfort: 'tokens/Density/Comfort.json',
  compact: 'tokens/Density/Compact.json',
  dense: 'tokens/Density/Dense.json',
};

// Every Grid file is validated. At :root, Comfort keeps today's responsive
// --kd-grid-gap from grid.scss and emits nothing. As an attribute,
// [data-kd-density='comfort'] restores those same values (16 / 32 from md
// up), so Comfort nested in Compact or Dense gets them back (D-019). The
// export has no Dense grid set: Dense uses Compact (D-004).
const GRID_SET_FILES = {
  comfort: 'tokens/Grid/Comfort.json',
  compact: 'tokens/Grid/Compact.json',
  dense: 'tokens/Grid/Compact.json',
};
const GRID_EMITTED_MODES = ['compact', 'dense'];

const SPACING_SET_FILE = 'tokens/Spacing/Mode 1.json';
const SPACING_SCSS_FILE = 'src/scss/variables/spacing.scss';
const GRID_SCSS_FILE = 'src/scss/variables/grid.scss';
const BREAKPOINTS_SCSS_FILE = 'src/scss/variables/breakpoints.scss';

const DENSITY_SCSS_OUT = 'src/scss/variables/density.scss';
const DENSITY_STANDALONE_OUT = 'src/scss/density.scss';
const DENSITY_SHADOW_OUT = 'src/common/density/index.ts';

// Token path in tokens/Density → canonical CSS name (`cssName` in
// density-rollout/figma/tokens.json; see proposals/density-mechanism.md).
const DENSITY_TOKEN_MAP = [
  { path: 'density-XXS', cssName: '--kd-density-xxs', kind: 'spacing' },
  { path: 'density-XS', cssName: '--kd-density-xs', kind: 'spacing' },
  { path: 'density-S', cssName: '--kd-density-s', kind: 'spacing' },
  { path: 'density-M', cssName: '--kd-density-m', kind: 'spacing' },
  { path: 'density-L', cssName: '--kd-density-l', kind: 'spacing' },
  {
    path: 'Dashboard/widget-gap',
    cssName: '--kd-density-dashboard-widget-gap',
    kind: 'spacing',
  },
  {
    path: 'Dashboard/section-gap',
    cssName: '--kd-density-dashboard-section-gap',
    kind: 'spacing',
  },
  {
    path: 'Page/section-gap-L',
    cssName: '--kd-density-page-section-gap-l',
    kind: 'spacing',
  },
  {
    path: 'Page/section-gap-M',
    cssName: '--kd-density-page-section-gap-m',
    kind: 'spacing',
  },
  // Boolean: true → `initial` (invalid at computed time, so a component's
  // var() fallback, i.e. today's display, applies); false → `none` (D-018).
  {
    path: 'Subtitle',
    cssName: '--kd-density-subtitle-display',
    kind: 'display',
  },
];

const GRID_TOKEN_MAP = [
  { path: 'Gutter', cssName: '--kd-grid-gap', kind: 'spacing' },
];
// Present in the Grid export but intentionally not emitted (D-014).
const GRID_IGNORED_PATHS = ['Offset', 'Width'];

const DENSITY_HEADER = [
  'GENERATED FILE - DO NOT EDIT.',
  'Generated by build-tokens.js from tokens/Density, tokens/Grid and',
  'tokens/Spacing. Change the token files and run `npm run build:tokens`.',
];

const DENSITY_USAGE = [
  'Shidoka density modes: set data-kd-density="comfort|compact|dense" on any',
  'element. Values use the --kd-spacing-* custom properties from root.css.',
  'root.css already includes these rules; if you load css/density.css on its',
  'own, load it after root.css.',
];

function flattenTokenNodes(json, prefix = '', out = new Map()) {
  for (const [key, value] of Object.entries(json || {})) {
    const path = prefix ? `${prefix}/${key}` : key;
    if (isTokenNode(value)) out.set(path, value);
    else if (value && typeof value === 'object')
      flattenTokenNodes(value, path, out);
  }
  return out;
}

function parseCodeSpacingScale(scssText) {
  const match = /\$spacingInPixels\s*:\s*([^;]+);/.exec(scssText || '');
  if (!match || !/--kd-spacing-/.test(scssText)) return null;
  const values = match[1]
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .map(Number);
  if (!values.length || values.some((v) => !Number.isFinite(v))) return null;
  return new Set(values);
}

function resolveSpacingVar(raw, ctx, where, seen = []) {
  const { spacingTokens, codeScale, errors } = ctx;

  if (isRef(raw)) {
    const refPath = String(raw)
      .trim()
      .replace(/[{}]/g, '')
      .split('.')
      .join('/');
    if (seen.includes(refPath)) {
      errors.push(
        `${where}: circular reference ${seen.join(' → ')} → ${refPath}`
      );
      return null;
    }
    const target = spacingTokens.get(refPath);
    if (!target) {
      errors.push(
        `${where}: can't resolve reference ${raw} (no such token in ${SPACING_SET_FILE})`
      );
      return null;
    }
    return resolveSpacingVar(target.$value, ctx, where, [...seen, refPath]);
  }

  const num =
    typeof raw === 'number'
      ? raw
      : /^\s*\d+(\.\d+)?\s*(px)?\s*$/.test(String(raw))
      ? parseFloat(raw)
      : NaN;
  if (!Number.isFinite(num)) {
    errors.push(
      `${where}: value ${JSON.stringify(raw)} is not a spacing value`
    );
    return null;
  }
  if (!codeScale.has(num)) {
    errors.push(
      `${where}: ${num}px has no --kd-spacing-${num} in ${SPACING_SCSS_FILE} (off-scale density values fail the build, decision D-020)`
    );
    return null;
  }
  return `var(--kd-spacing-${num})`;
}

function resolveDisplay(raw, where, errors) {
  const v = String(raw).trim().toLowerCase();
  if (v === 'true') return 'initial';
  if (v === 'false') return 'none';
  errors.push(`${where}: expected a boolean, got ${JSON.stringify(raw)}`);
  return null;
}

function resolveSet({ file, json, map, ignored = [], ctx }) {
  const nodes = flattenTokenNodes(json);
  const known = new Set([...map.map((t) => t.path), ...ignored]);
  for (const path of nodes.keys()) {
    if (!known.has(path))
      ctx.errors.push(`${file}: unknown token "${path}" (no agreed CSS name)`);
  }
  const entries = [];
  for (const token of map) {
    const where = `${file} → ${token.path}`;
    const node = nodes.get(token.path);
    if (!node) {
      ctx.errors.push(`${where}: token is missing`);
      continue;
    }
    const value =
      token.kind === 'display'
        ? resolveDisplay(node.$value, where, ctx.errors)
        : resolveSpacingVar(node.$value, ctx, where);
    if (value !== null) entries.push([token.cssName, value]);
  }
  return entries;
}

function densitySelectors(mode, scope, root) {
  const attr = `[data-kd-density='${mode}']`;
  if (scope === 'shadow') return [`:host(${attr})`, attr];
  return root ? [':root', attr] : [attr];
}

// Both outputs use the resolved breakpoint value (read from breakpoints.scss),
// so density.scss needs no @use and css/density.css emits only density rules.
function renderDensityRules(rules, scope, breakpoint) {
  return rules
    .map((rule) => {
      const selectors = densitySelectors(rule.mode, scope, rule.root).join(
        ',\n'
      );
      const decls = rule.decls
        .map(([name, value]) => `  ${name}: ${value};`)
        .join('\n');
      const block = `${selectors} {\n${decls}\n}\n`;
      if (!rule.media) return block;
      const indented = block.replace(/^(?=.)/gm, '  ');
      const note =
        scope === 'shadow'
          ? ''
          : `// ${breakpoint.value} = $${breakpoint.name} in breakpoints.scss; checked by build-tokens.js\n`;
      return `${note}@media (min-width: ${breakpoint.value}) {\n${indented}}\n`;
    })
    .join('\n');
}

// D-019: today's --kd-grid-gap in grid.scss: the base value, and the value
// from the breakpoint grid.scss uses.
function parseGridGap(gridScss, breakpointsScss) {
  const base = /:root\s*\{[^}@]*?--kd-grid-gap:\s*(\d+)px;/.exec(
    gridScss || ''
  );
  const media =
    /@media\s*\(min-width:\s*breakpoints\.\$(bp-[\w-]+)\)\s*\{\s*--kd-grid-gap:\s*(\d+)px;/.exec(
      gridScss || ''
    );
  if (!base || !media) return null;
  const bp = new RegExp(`\\$${media[1]}\\s*:\\s*([^;]+);`).exec(
    breakpointsScss || ''
  );
  if (!bp) return null;
  return {
    base: Number(base[1]),
    md: Number(media[2]),
    bpName: media[1],
    breakpoint: { name: media[1], value: bp[1].trim() },
  };
}

const lineComments = (lines) => lines.map((l) => `// ${l}`).join('\n');

function renderDensityScss(rules, breakpoint) {
  return `${lineComments(DENSITY_HEADER)}
//
${lineComments(DENSITY_USAGE)}

${renderDensityRules(rules, 'document', breakpoint)}`;
}

// Standalone entry for css/density.css. The loud comment (/*! */) survives
// compressed output, so the usage note reaches density.css but not root.css.
function renderDensityStandalone() {
  return `${lineComments(DENSITY_HEADER)}

/*!
${DENSITY_USAGE.map((l) => ` * ${l}`).join('\n')}
 */
@use 'variables/density.scss';
`;
}

function renderDensityShadowModule(rules, breakpoint) {
  return `${lineComments(DENSITY_HEADER)}

/**
 * Density custom properties for use inside a shadow root.
 *
 * The same blocks as \`css/density.css\`, with \`:host([data-kd-density='…'])\`
 * and \`[data-kd-density='…']\` selectors, so a component or template can switch
 * the mode of its host or of a region inside its own shadow root. There is no
 * bare \`:host\` default: an unscoped host keeps inheriting the mode from the
 * document. Values use the \`--kd-spacing-*\` custom properties from root.css.
 *
 * Plain CSS text, so foundation needs no runtime dependency. In Lit:
 * \`static styles = [unsafeCSS(densityStyles), componentStyles]\`.
 */
// eslint-disable-next-line @typescript-eslint/no-inferrable-types
export const densityStyles: string = \`
${renderDensityRules(rules, 'shadow', breakpoint)}\`;
`;
}

// Resolves and validates everything; writes nothing. Returns the files to
// write, or the errors.
async function resolveDensityOutputs() {
  const errors = [];

  const spacingJson = await readJsonIfExists(SPACING_SET_FILE);
  if (!spacingJson)
    errors.push(`${SPACING_SET_FILE}: missing or not valid JSON`);

  let spacingScss = null;
  try {
    spacingScss = await fs.readFile(SPACING_SCSS_FILE, 'utf8');
  } catch {
    // reported below
  }
  const codeScale = parseCodeSpacingScale(spacingScss);
  if (!codeScale)
    errors.push(
      `${SPACING_SCSS_FILE}: can't read the --kd-spacing-* scale ($spacingInPixels)`
    );

  let gridScss = null;
  let breakpointsScss = null;
  try {
    gridScss = await fs.readFile(GRID_SCSS_FILE, 'utf8');
    breakpointsScss = await fs.readFile(BREAKPOINTS_SCSS_FILE, 'utf8');
  } catch {
    // reported below
  }
  const gridGap = parseGridGap(gridScss, breakpointsScss);
  if (!gridGap)
    errors.push(
      `${GRID_SCSS_FILE} / ${BREAKPOINTS_SCSS_FILE}: can't read today's responsive --kd-grid-gap and its breakpoint (D-019)`
    );
  else if (gridGap.bpName !== 'bp-md')
    errors.push(
      `${GRID_SCSS_FILE}: expected the responsive --kd-grid-gap at $bp-md, found $${gridGap.bpName} (D-019)`
    );

  if (errors.length) return { errors, files: [] };

  const ctx = {
    spacingTokens: flattenTokenNodes(spacingJson),
    codeScale,
    errors,
  };

  if (await readJsonIfExists('tokens/Grid/Dense.json'))
    console.warn(
      'build-tokens.js: tokens/Grid/Dense.json exists, but Dense uses the Compact grid (D-004). Revisit D-004 before using it.'
    );

  // Resolve each file once, so a shared file (Dense reuses Compact's grid)
  // reports its errors once.
  const resolved = new Map();
  async function resolveFile(file, map, ignored) {
    if (!resolved.has(file)) {
      const json = await readJsonIfExists(file);
      if (!json) {
        errors.push(`${file}: missing or not valid JSON`);
        resolved.set(file, []);
      } else {
        resolved.set(file, resolveSet({ file, json, map, ignored, ctx }));
      }
    }
    return resolved.get(file);
  }

  const modeEntries = {};
  const comfortGutter = {};
  for (const mode of DENSITY_MODES) {
    modeEntries[mode] = [
      ...(await resolveFile(DENSITY_SET_FILES[mode], DENSITY_TOKEN_MAP)),
    ];
    const gridEntries = await resolveFile(
      GRID_SET_FILES[mode],
      GRID_TOKEN_MAP,
      GRID_IGNORED_PATHS
    );
    if (GRID_EMITTED_MODES.includes(mode))
      modeEntries[mode].push(...gridEntries);
    else comfortGutter.value = gridEntries[0]?.[1];
  }

  // D-019: the Comfort attribute restores today's responsive gap. Values
  // come from grid.scss; the md value must equal Grid Comfort's Gutter.
  const where = `${GRID_SCSS_FILE} → --kd-grid-gap`;
  const comfortBase = resolveSpacingVar(gridGap.base, ctx, where);
  const comfortMd = resolveSpacingVar(gridGap.md, ctx, `${where} (md)`);
  if (comfortGutter.value && comfortMd && comfortGutter.value !== comfortMd)
    errors.push(
      `${GRID_SET_FILES.comfort} → Gutter (${comfortGutter.value}) differs from ${where} from md up (${comfortMd}) (D-019)`
    );

  const rules = [];
  for (const mode of DENSITY_MODES) {
    rules.push({ mode, root: mode === 'comfort', decls: modeEntries[mode] });
    if (mode === 'comfort' && comfortBase && comfortMd)
      rules.push(
        { mode, decls: [['--kd-grid-gap', comfortBase]] },
        { mode, media: true, decls: [['--kd-grid-gap', comfortMd]] }
      );
  }

  // Last line of defence: never write a var() that points at nothing.
  for (const rule of rules) {
    for (const [name, value] of rule.decls) {
      for (const [, ref] of value.matchAll(/var\((--[\w-]+)/g)) {
        const n = /^--kd-spacing-(\d+(?:\.\d+)?)$/.exec(ref);
        if (!n || !codeScale.has(Number(n[1])))
          errors.push(`${rule.mode} → ${name}: unresolved ${ref}`);
      }
    }
  }

  if (errors.length) return { errors, files: [] };

  return {
    errors,
    files: [
      [DENSITY_SCSS_OUT, renderDensityScss(rules, gridGap.breakpoint)],
      [DENSITY_STANDALONE_OUT, renderDensityStandalone()],
      [
        DENSITY_SHADOW_OUT,
        renderDensityShadowModule(rules, gridGap.breakpoint),
      ],
    ],
  };
}

function failDensity(errors) {
  console.error('Density token errors (no files were written):');
  for (const e of errors) console.error('  -', e);
  console.error(
    'A new or renamed Density/Grid token needs an agreed CSS name in build-tokens.js and the density proposal (density-rollout/proposals/density-mechanism.md). A reference or value that cannot be resolved must be fixed in the token files (tokens/Density, tokens/Grid, tokens/Spacing) or in the --kd-spacing-* scale (src/scss/variables/spacing.scss).'
  );
  process.exitCode = 1;
}

run()
  .then(() => {})
  .catch((err) => {
    console.error('build-tokens.js failed:', err);
    process.exit(1);
  });

Object.defineProperty(global, 'setLegacy', {
  value: (d, dd) => {
    globalDark = d;
    globalDarkDeprecated = dd;
  },
});

(async () => {
  const designersTokens = await readJsonIfExists('tokens/tokens.json');
  let d = null;
  let dd = null;
  if (designersTokens) {
    d =
      designersTokens['Themes/Dark'] ??
      designersTokens['Themes/Dark.json'] ??
      null;
    dd =
      designersTokens['Deprecated/Dark'] ??
      designersTokens['Deprecated/Dark.json'] ??
      null;
  } else {
    d = await readJsonIfExists('tokens/Themes/Dark.json');
    dd = await readJsonIfExists('tokens/Deprecated/Dark.json');
  }
  globalDark = d;
  globalDarkDeprecated = dd;
})();

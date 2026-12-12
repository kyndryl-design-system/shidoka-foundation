/**
 * Density tokens (density rollout, Stage 1, task 1.2).
 *
 * - values-match: the generated CSS equals the cross-check data copied from
 *   kds-shidoka-studio `density-rollout/figma/tokens.json` (fixtures/studio-tokens.json).
 * - same-source: the document CSS and the shadow-scope module give identical
 *   name/value pairs per mode.
 * - additions-only: root.css built from this branch keeps every token of the
 *   published 2.8.22 root.css, in order (fixtures/root-2.8.22.published.css.txt,
 *   from `npm pack @kyndryl-design-system/shidoka-foundation@2.8.22`,
 *   sha256 b7e89944f625c4f626889a3e6db2da87b2b7e58205c7a093729ef1ad028d93ce).
 *
 * - generator: its output is byte-identical to the committed files, and it
 *   fails without writing anything on bad tokens (run on a temp copy).
 *
 * Run with `npm run test:unit`.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import * as sass from 'sass-embedded';
import { afterAll, describe, expect, it } from 'vitest';

import { densityStyles } from '../../src/common/density';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const fromRepo = (p: string) => path.join(repo, p);

const MODES = ['comfort', 'compact', 'dense'] as const;
type Mode = (typeof MODES)[number];
type ScopeMap = Map<string, Map<string, string>>;

const studio = JSON.parse(
  readFileSync(path.join(here, 'fixtures/studio-tokens.json'), 'utf8')
);

function compile(file: string, style: 'expanded' | 'compressed') {
  return sass.compile(fromRepo(file), { style }).css;
}

function compileDensity(style: 'expanded' | 'compressed') {
  return compile('src/scss/variables/density.scss', style).trim();
}

interface Rule {
  selectors: string[];
  media: string | null;
  decls: [string, string][];
}

// Parses flat rules and rules inside @media blocks (one level), keeping the
// media condition on each rule so media rules are never merged into base ones.
function parseRules(css: string, media: string | null = null): Rule[] {
  const rules: Rule[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    const prelude = css.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    for (; depth && j < css.length; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') depth--;
    }
    const body = css.slice(open + 1, j - 1);
    if (prelude.startsWith('@media')) {
      const condition = prelude
        .replace(/^@media\s*/, '')
        .replace(/\s+/g, ' ')
        .replace(/\(\s*/g, '(')
        .replace(/\s*\)/g, ')');
      rules.push(...parseRules(body, condition));
    } else {
      const selectors = prelude
        .split(',')
        // Sass drops the quotes in attribute selectors; compare without them.
        .map((s) => s.trim().replace(/["']/g, ''))
        .filter(Boolean);
      const decls = body
        .split(';')
        .map((d) => d.trim())
        .filter(Boolean)
        .map((d) => {
          const k = d.indexOf(':');
          return [d.slice(0, k).trim(), d.slice(k + 1).trim()] as [
            string,
            string
          ];
        });
      rules.push({ selectors, media, decls });
    }
    i = j;
  }
  return rules;
}

const modeOf = (selector: string): Mode | null => {
  const m = /data-kd-density=(\w+)\]/.exec(selector);
  return m && (MODES as readonly string[]).includes(m[1])
    ? (m[1] as Mode)
    : null;
};

const scopeKey = (scope: string, media: string | null) =>
  media ? `${scope} @media ${media}` : scope;

// Keys: ':root', each mode's attribute ('comfort', …), and the same with
// ' @media <condition>' for media rules.
function toScopeMap(rules: Rule[]): ScopeMap {
  const out: ScopeMap = new Map();
  const add = (key: string, decls: [string, string][]) => {
    if (!out.has(key)) out.set(key, new Map());
    for (const [name, value] of decls) out.get(key)!.set(name, value);
  };
  for (const rule of rules) {
    const modes = new Set(
      rule.selectors.filter((s) => s !== ':root').map(modeOf)
    );
    expect(modes.size, `one mode per rule: ${rule.selectors}`).toBe(1);
    const [mode] = [...modes];
    expect(mode, `unknown selector ${rule.selectors}`).not.toBeNull();
    add(scopeKey(mode!, rule.media), rule.decls);
    if (rule.selectors.includes(':root'))
      add(scopeKey(':root', rule.media), rule.decls);
  }
  return out;
}

const documentCss = compileDensity('expanded');
const documentRules = parseRules(documentCss);
const documentScopes = toScopeMap(documentRules);
const shadowRules = parseRules(densityStyles);
const shadowScopes = toScopeMap(shadowRules);
const modeDecls = (mode: string) => documentScopes.get(mode)!;

// The md breakpoint, as grid.scss compiles it.
const gridCss = compile('src/scss/variables/grid.scss', 'expanded');
const mdQuery = `(${
  /@media \((min-width: [^)]+)\) \{\s*:root \{\s*--kd-grid-gap/.exec(
    gridCss
  )![1]
})`;
const todayGridGap = {
  base: /:root \{\s*--kd-grid-gap: ([^;]+);/.exec(gridCss)![1],
  md: /\{\s*:root \{\s*--kd-grid-gap: ([^;]+);/.exec(gridCss)![1],
};

// --kd-spacing-N → its px value, from the compiled spacing scale.
const spacingPx = new Map(
  [
    ...compile('src/scss/variables/spacing.scss', 'expanded').matchAll(
      /(--kd-spacing-\d+):\s*([^;]+);/g
    ),
  ].map((m) => [m[1], m[2].trim()])
);

function resolveSpacing(value: string) {
  const m = /^var\((--kd-spacing-\d+)\)$/.exec(value);
  expect(m, `${value} is not var(--kd-spacing-N)`).not.toBeNull();
  const px = spacingPx.get(m![1]);
  expect(px, `${m![1]} is not defined in spacing.scss`).toBeDefined();
  return { ref: m![1], px };
}

describe('density tokens: values match tokens.json', () => {
  const density = studio.collections.density;
  const grid = studio.collections.grid;
  const densityNames = Object.values<any>(density.tokens).map((t) => t.cssName);

  it('emits exactly the agreed rules and tokens', () => {
    expect([...documentScopes.keys()].sort()).toEqual(
      [
        ':root',
        'comfort',
        `comfort @media ${mdQuery}`,
        'compact',
        'dense',
      ].sort()
    );
    expect([...documentScopes.get(':root')!.keys()].sort()).toEqual(
      [...densityNames].sort()
    );
    // Every attribute mode sets --kd-grid-gap: Compact and Dense from the
    // Grid gutter (D-004), Comfort restores today's value (D-019).
    for (const mode of MODES)
      expect([...modeDecls(mode).keys()].sort()).toEqual(
        [...densityNames, '--kd-grid-gap'].sort()
      );
    expect([
      ...documentScopes.get(`comfort @media ${mdQuery}`)!.keys(),
    ]).toEqual(['--kd-grid-gap']);
  });

  for (const [key, token] of Object.entries<any>(density.tokens)) {
    for (const mode of MODES) {
      it(`${token.cssName} in ${mode} (${key})`, () => {
        const actual = modeDecls(mode).get(token.cssName);
        expect(actual).toBeDefined();
        if (token.type === 'boolean') {
          // true → `initial` (component fallback applies), false → `none` (D-018).
          expect(actual).toBe(token.values[mode] ? 'initial' : 'none');
        } else {
          const { ref, px } = resolveSpacing(actual!);
          expect(ref).toBe(token.scaleRef[mode]);
          expect(px).toBe(token.values[mode]);
        }
        if (mode === 'comfort')
          expect(documentScopes.get(':root')!.get(token.cssName)).toBe(actual);
      });
    }
  }

  it('leaves --kd-grid-gap alone at :root', () => {
    for (const [key, decls] of documentScopes)
      if (key.startsWith(':root'))
        expect(decls.has('--kd-grid-gap'), key).toBe(false);
  });

  it('the Comfort attribute restores 16, and 32 from md up (D-019)', () => {
    const base = resolveSpacing(modeDecls('comfort').get('--kd-grid-gap')!);
    const md = resolveSpacing(
      documentScopes.get(`comfort @media ${mdQuery}`)!.get('--kd-grid-gap')!
    );
    expect(base.px).toBe('16px');
    expect(md.px).toBe('32px');
    // Equal to today's grid.scss values and to Grid Comfort's Gutter.
    expect(base.px).toBe(todayGridGap.base);
    expect(md.px).toBe(todayGridGap.md);
    expect(md.ref).toBe(grid.tokens.gutter.scaleRef.comfort);
    expect(md.px).toBe(grid.tokens.gutter.values.comfort);
  });

  for (const mode of ['compact', 'dense'] as const) {
    it(`--kd-grid-gap in ${mode} equals the Grid gutter (Dense uses Compact, D-004)`, () => {
      const gutter = grid.tokens.gutter;
      const { ref, px } = resolveSpacing(modeDecls(mode).get('--kd-grid-gap')!);
      expect(ref).toBe(gutter.scaleRef.compact);
      expect(px).toBe(gutter.values.compact);
    });
  }

  it('emits no Grid Offset/Width and no Component Size tokens', () => {
    for (const decls of documentScopes.values())
      for (const name of decls.keys())
        expect(name).not.toMatch(/offset|width|height|--kd-size|radius/i);
  });

  it('never emits a var() to an undefined property', () => {
    for (const decls of documentScopes.values())
      for (const value of decls.values())
        for (const [, ref] of value.matchAll(/var\((--[\w-]+)/g))
          expect(spacingPx.has(ref), ref).toBe(true);
  });
});

describe('density tokens: document CSS and shadow module share one source', () => {
  it('has identical name/value pairs per mode, including media rules', () => {
    const withoutRoot = [...documentScopes].filter(
      ([key]) => !key.startsWith(':root')
    );
    expect([...shadowScopes].map(([key, decls]) => [key, [...decls]])).toEqual(
      withoutRoot.map(([key, decls]) => [key, [...decls]])
    );
  });

  it('uses the agreed selectors, in order, after the same breakpoint', () => {
    const shape = (rules: Rule[]) =>
      rules.map((r) => ({ selectors: r.selectors, media: r.media }));
    const attr = (mode: string) => `[data-kd-density=${mode}]`;
    expect(shape(documentRules)).toEqual([
      { selectors: [':root', attr('comfort')], media: null },
      { selectors: [attr('comfort')], media: null },
      { selectors: [attr('comfort')], media: mdQuery },
      { selectors: [attr('compact')], media: null },
      { selectors: [attr('dense')], media: null },
    ]);
    const host = (mode: string) => [`:host(${attr(mode)})`, attr(mode)];
    expect(shape(shadowRules)).toEqual([
      { selectors: host('comfort'), media: null },
      { selectors: host('comfort'), media: null },
      { selectors: host('comfort'), media: mdQuery },
      { selectors: host('compact'), media: null },
      { selectors: host('dense'), media: null },
    ]);
  });
});

// Split compressed CSS into comparable tokens, keeping the delimiters.
const normalise = (css: string) =>
  css
    .split(/(?<=[{};])/)
    .map((t) => t.trim())
    .filter(Boolean);

function additionsOnly(oldCss: string, newCss: string) {
  const oldTokens = normalise(oldCss);
  const newTokens = normalise(newCss);
  const added: string[] = [];
  let i = 0;
  for (const token of newTokens) {
    if (i < oldTokens.length && token === oldTokens[i]) i++;
    else added.push(token);
  }
  return { missing: oldTokens.slice(i), added };
}

describe('root.css compatibility with published 2.8.22', () => {
  const published = readFileSync(
    path.join(here, 'fixtures/root-2.8.22.published.css.txt'),
    'utf8'
  );
  const density = normalise(compileDensity('compressed'));
  const paletteAdditions = [
    '--kd-color-ai-interactive-10: #d4d4e8',
    '--kd-color-ai-interactive-15: #bbbbdb',
    '--kd-color-ai-interactive-20: #a2a2ce',
    '--kd-color-ai-interactive-25: #8988c0',
    '--kd-color-ai-interactive-30: #706fb3',
    '--kd-color-ai-interactive-35: #5756a6',
    '--kd-color-ai-interactive-40: #484786',
    '--kd-color-ai-interactive-45: #403f74',
    '--kd-color-ai-interactive-50: #373662',
    '--kd-color-ai-interactive-60: #2f2e50',
    '--kd-color-ai-interactive-70: #26263f',
    '--kd-color-ai-interactive-75: #1a1924',
    '--kd-color-ai-interactive-80: #15151b',
    '--kd-color-ai-interactive-90: #121219',
    '--kd-color-ai-interactive-100: #0e0e17',
    '--kd-color-ai-interactive-01: #f5f5fa',
    '--kd-color-ai-interactive-05: #e1e1ef',
  ];
  const semanticAdditions = [
    '--kd-color-text-status-informational: light-dark(var(--kd-color-misc-blue-dark), var(--kd-color-misc-blue-dark))',
    '--kd-color-border-level-default: light-dark(var(--kd-color-dark-stone-50), var(--kd-color-cool-gray-40))',
    '--kd-color-status-error-critical-light: light-dark(var(--kd-color-rag-critical-20), var(--kd-color-rag-critical-20))',
    '--kd-color-status-error-critical-dark: light-dark(var(--kd-color-rag-critical-100), var(--kd-color-rag-critical-100))',
    // Compatibility aliases exported from the Foundation Library.
    '--kd-color-text-primary: light-dark(var(--kd-color-text-level-primary), var(--kd-color-text-level-primary))',
    '--kd-color-background-primary: light-dark(var(--kd-color-background-menu-state-hover), var(--kd-color-background-menu-state-hover))',
    '--kd-color-text-inversed: light-dark(var(--kd-color-text-button-dark-primary), var(--kd-color-text-button-dark-primary))',
    '--kd-color-background-primary-pressed: light-dark(var(--kd-color-background-menu-state-pressed), var(--kd-color-background-menu-state-pressed))',
    '--kd-color-border-focus: light-dark(var(--kd-color-border-variants-focus), var(--kd-color-border-variants-focus))',
    '--kd-color-text-link: light-dark(var(--kd-color-text-link-level-default), var(--kd-color-text-link-level-default))',
    '--kd-color-text-link-hover: light-dark(var(--kd-color-text-link-level-hover), var(--kd-color-text-link-level-hover))',
    '--kd-color-text-pressed: light-dark(var(--kd-color-text-link-level-pressed), var(--kd-color-text-link-level-pressed))',
    '--kd-color-text-secondary: light-dark(var(--kd-color-text-level-secondary), var(--kd-color-text-level-secondary))',
    '--kd-color-background-hover: light-dark(var(--kd-color-background-button-ghost-state-hover), var(--kd-color-background-button-ghost-state-hover))',
    '--kd-color-border-subtle: light-dark(var(--kd-color-border-level-secondary), var(--kd-color-border-level-secondary))',
    '--kd-color-background-ui-error-subtle: light-dark(var(--kd-color-background-status-buttons-error-enabled), var(--kd-color-background-status-buttons-error-enabled))',
    '--kd-color-border-variants-interactive: light-dark(var(--kd-color-border-variants-focus), var(--kd-color-border-variants-focus))',
    '--kd-color-background-ui-soft: light-dark(var(--kd-color-background-highlight-fill), var(--kd-color-background-highlight-fill))',
    '--kd-color-border-button-ai-state-highlight: light-dark(var(--kd-color-border-variants-ai), var(--kd-color-border-variants-ai))',
    '--kd-color-border-button-secondary-ai-hover: light-dark(var(--kd-color-border-button-ai-secondary-hover), var(--kd-color-border-button-ai-secondary-hover))',
    '--kd-color-tag-border-error-selected: light-dark(var(--kd-color-border-status-buttons-information-low-selected), var(--kd-color-border-status-buttons-information-low-selected))',
    '--kd-color-text-tertiary: light-dark(var(--kd-color-text-level-tertiary), var(--kd-color-text-level-tertiary))',
    '--kd-color-button-tertiary-state-focused: light-dark(var(--kd-color-border-variants-focus), var(--kd-color-border-variants-focus))',
    '--kd-color-code-language-javascript: light-dark(var(--kd-color-code-view-language-javascript), var(--kd-color-code-view-language-javascript))',
    '--kd-color-code-viewattr-name: light-dark(var(--kd-color-code-view-attr-name), var(--kd-color-code-view-attr-name))',
    '--kd-color-background-success: light-dark(var(--kd-color-status-success-dark), var(--kd-color-status-success-dark))',
    '--kd-color-coolgray-10: light-dark(var(--kd-color-cool-gray-10), var(--kd-color-cool-gray-10))',
  ];

  function removeExpectedColors(
    css: string,
    firstProperty: string,
    expected: string[]
  ) {
    const selector = ':root{';
    const rule = css.indexOf(selector + firstProperty + ':');
    expect(
      rule,
      `Missing color rule starting with ${firstProperty}`
    ).toBeGreaterThanOrEqual(0);
    const start = rule + selector.length;
    const end = css.indexOf('}', start);
    const declarations = css.slice(start, end).split(';');
    expect(
      declarations.filter((declaration) => expected.includes(declaration)),
      `Expected color additions in the rule starting with ${firstProperty}`
    ).toEqual(expected);

    // Rejoin the rule so the last declaration keeps Sass's omitted semicolon.
    const retained = declarations.filter(
      (declaration) => !expected.includes(declaration)
    );
    return css.slice(0, start) + retained.join(';') + css.slice(end);
  }

  function expectCompatibleRootCss(css: string) {
    const withoutPalette = removeExpectedColors(
      css,
      '--kd-color-neutral-black',
      paletteAdditions
    );
    const withoutNewColors = removeExpectedColors(
      withoutPalette,
      '--kd-color-background-container-default',
      semanticAdditions
    );
    const { missing, added } = additionsOnly(published, withoutNewColors);
    expect(
      missing[0],
      'First missing or changed published CSS token'
    ).toBeUndefined();
    const mismatch = density.findIndex(
      (token, index) => token !== added[index]
    );
    if (mismatch !== -1) {
      expect(
        added[mismatch],
        'First missing or changed density CSS token'
      ).toBe(density[mismatch]);
    }
    expect(added[density.length], 'First extra CSS addition').toBeUndefined();
  }

  it('root.css compiled from src preserves published CSS and adds the expected colors and density', () => {
    expectCompatibleRootCss(compile('src/scss/root.scss', 'compressed'));
  });

  const built = fromRepo('dist/css/root.css');
  const hasBuilt = existsSync(built);
  if (!hasBuilt)
    console.warn(
      '[density] Skipping the dist/css/root.css additions-only check: dist/css/root.css not found. Run `npm run build` first to include it.'
    );
  it.skipIf(!hasBuilt)(
    'dist/css/root.css (npm run build) too [skipped when dist is absent: run npm run build]',
    () => {
      const css = readFileSync(built, 'utf8');
      expect(
        css.trim() === compile('src/scss/root.scss', 'compressed').trim(),
        'dist/css/root.css is out of date with src/scss/root.scss. Run `npm run build`, then rerun the tests.'
      ).toBe(true);
      expectCompatibleRootCss(css);
    }
  );

  it('detects a removed or changed token', () => {
    const changed = published.replace(
      '--kd-grid-gap: 32px',
      '--kd-grid-gap: 24px'
    );
    expect(changed).not.toBe(published);
    expect(additionsOnly(published, changed).missing.length).toBeGreaterThan(0);
  });
});

describe('density generator (build-tokens.js)', () => {
  const GENERATED = [
    'src/scss/variables/density.scss',
    'src/scss/density.scss',
    'src/common/density/index.ts',
  ];
  const COLOUR = [
    'src/scss/variables/colorPalette.scss',
    'src/scss/variables/colorSemantic.scss',
  ];
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  // A temp copy of the generator's inputs; `mutate` edits it before the run.
  function runGenerator(mutate?: (dir: string) => void) {
    const dir = mkdtempSync(path.join(tmpdir(), 'kd-density-'));
    dirs.push(dir);
    cpSync(fromRepo('tokens'), path.join(dir, 'tokens'), { recursive: true });
    mkdirSync(path.join(dir, 'src/scss/variables'), { recursive: true });
    for (const file of ['spacing', 'grid', 'breakpoints'])
      cpSync(
        fromRepo(`src/scss/variables/${file}.scss`),
        path.join(dir, `src/scss/variables/${file}.scss`)
      );
    mutate?.(dir);
    const result = spawnSync(process.execPath, [fromRepo('build-tokens.js')], {
      cwd: dir,
      encoding: 'utf8',
    });
    return { dir, ...result };
  }

  function editJson(dir: string, file: string, edit: (json: any) => void) {
    const p = path.join(dir, file);
    const json = JSON.parse(readFileSync(p, 'utf8'));
    edit(json);
    writeFileSync(p, JSON.stringify(json, null, 2));
  }

  it('committed outputs are up to date (byte-identical to a fresh run)', () => {
    const { dir, status, stderr } = runGenerator();
    expect(status, stderr).toBe(0);
    for (const file of [...GENERATED, ...COLOUR])
      expect(readFileSync(path.join(dir, file), 'utf8'), file).toBe(
        readFileSync(fromRepo(file), 'utf8')
      );
  });

  it('css/density.css starts with the usage note, then the same rules', () => {
    const standalone = compile('src/scss/density.scss', 'compressed');
    expect(standalone).toMatch(/^\/\*!.*load it after root\.css/s);
    expect(standalone.replace(/^\/\*![\s\S]*?\*\/\s*/, '')).toBe(
      compile('src/scss/variables/density.scss', 'compressed')
    );
  });

  it('css/density.css contains only density rules', () => {
    const outputs: [string, string][] = [
      ['src/scss/density.scss', compile('src/scss/density.scss', 'compressed')],
    ];
    const built = fromRepo('dist/css/density.css');
    if (existsSync(built))
      outputs.push(['dist/css/density.css', readFileSync(built, 'utf8')]);
    else
      console.warn(
        '[density] dist/css/density.css not found; checking the compiled source only. Run `npm run build` to include it.'
      );
    const attr = (mode: string) => `[data-kd-density=${mode}]`;
    for (const [label, css] of outputs) {
      expect(css, label).not.toMatch(/--kd-current-breakpoint/);
      const rules = parseRules(css.replace(/^\/\*![\s\S]*?\*\//, ''));
      expect(
        rules.map((r) => ({ selectors: r.selectors, media: r.media })),
        label
      ).toEqual([
        { selectors: [':root', attr('comfort')], media: null },
        { selectors: [attr('comfort')], media: null },
        { selectors: [attr('comfort')], media: mdQuery },
        { selectors: [attr('compact')], media: null },
        { selectors: [attr('dense')], media: null },
      ]);
    }
  });

  const failures: [string, (dir: string) => void, RegExp][] = [
    [
      'an unresolved reference',
      (dir) =>
        editJson(dir, 'tokens/Density/Comfort.json', (j) => {
          j['density-S'].$value = '{Height.H-M}';
        }),
      /density-S: can't resolve reference \{Height\.H-M\}/,
    ],
    [
      'an off-scale value',
      (dir) =>
        editJson(dir, 'tokens/Density/Compact.json', (j) => {
          j['density-M'].$value = '{spacer-6}';
        }),
      /density-M: 6px has no --kd-spacing-6 .*decision D-020/,
    ],
    [
      'an unknown Density token',
      (dir) =>
        editJson(dir, 'tokens/Density/Dense.json', (j) => {
          j['density-XL'] = { $type: 'number', $value: '{spacer-32}' };
        }),
      /unknown token "density-XL"/,
    ],
    [
      'an unknown Grid Comfort token',
      (dir) =>
        editJson(dir, 'tokens/Grid/Comfort.json', (j) => {
          j['Margin'] = { $type: 'number', $value: 24 };
        }),
      /Grid\/Comfort\.json: unknown token "Margin"/,
    ],
    [
      'a Grid Comfort gutter that differs from grid.scss at md',
      (dir) =>
        editJson(dir, 'tokens/Grid/Comfort.json', (j) => {
          j['Gutter'].$value = 24;
        }),
      /Gutter \(var\(--kd-spacing-24\)\) differs from .*grid\.scss.*\(D-019\)/,
    ],
  ];

  for (const [label, mutate, message] of failures) {
    it(`fails on ${label} and writes nothing`, () => {
      const { dir, status, stderr } = runGenerator(mutate);
      expect(status).toBe(1);
      expect(stderr).toMatch(message);
      expect(stderr).toMatch(/needs an agreed CSS name in build-tokens\.js/);
      for (const file of [...GENERATED, ...COLOUR])
        expect(existsSync(path.join(dir, file)), file).toBe(false);
    });
  }

  it('reports a Compact grid error once, although Dense reuses Compact', () => {
    const { status, stderr } = runGenerator((dir) =>
      editJson(dir, 'tokens/Grid/Compact.json', (j) => {
        j['Gutter'].$value = 6;
      })
    );
    expect(status).toBe(1);
    expect(stderr.match(/Grid\/Compact\.json → Gutter/g)).toHaveLength(1);
  });
});

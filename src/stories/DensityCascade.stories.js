/**
 * Density cascade tests (density rollout, Stage 1, task 1.3).
 *
 * Test-only stories: their play functions assert computed styles, and
 * `vitest run --project=storybook` runs them in every browser the project
 * configures. Tagged `!dev` and `!autodocs`, so they aren't in the sidebar or
 * the docs; the `test` tag keeps them in the vitest run.
 *
 * - Grid and subtitle: `--kd-grid-gap` and the subtitle display switch,
 *   including Comfort nested in Compact and Dense (D-004, D-018, D-019).
 *   Breakpoints use same-origin iframes of fixed widths, because media
 *   queries inside an iframe use the iframe's own viewport. That needs no
 *   runner-specific viewport API, so it works the same in Storybook and in
 *   every vitest browser.
 * - Custom element: padding from `var(--kd-density-m)` inside an open shadow
 *   root, with the attribute on the host, a parent, a grandparent and <html>.
 * - Nesting: the innermost attribute wins.
 * - Shadow module: `densityStyles` in a constructed stylesheet switches mode
 *   inside a shadow root, by region attribute and by
 *   `:host([data-kd-density])`.
 *
 * Expected values are the approved proposal's token table
 * (density-rollout/proposals/density-mechanism.md); the unit tests check the
 * generated CSS against tokens.json. Every px value is also compared with the
 * computed `--kd-spacing-N` it should come from.
 */
import { html } from 'lit';
import { expect } from 'storybook/test';

import { densityStyles } from '../common/density';
import variablesCss from '../scss/variables/index.scss?inline';
import studioTokens from '../../test/density/fixtures/studio-tokens.json';

const ATTR = 'data-kd-density';
const MODES = ['comfort', 'compact', 'dense'];

/** Spacing scale step (`--kd-spacing-N`) of each density token, per mode. */
// Expected values per mode, in px, from the same Figma-extracted fixture the
// unit tests use (test/density/fixtures/studio-tokens.json, a copy of Studio's
// density-rollout/figma/tokens.json). A token change is updated in one place.
const SCALE = Object.fromEntries(
  ['comfort', 'compact', 'dense'].map((mode) => [
    mode,
    Object.fromEntries(
      Object.values(studioTokens.collections.density.tokens)
        .filter((t) => t.type === 'spacing')
        .map((t) => [
          t.cssName.replace('--kd-density-', ''),
          parseInt(t.values[mode], 10),
        ])
    ),
  ])
);

// --- helpers ---------------------------------------------------------------

const resetRoot = () => document.documentElement.removeAttribute(ATTR);

const prop = (el, name) =>
  el.ownerDocument.defaultView
    .getComputedStyle(el)
    .getPropertyValue(name)
    .trim();

const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** The four computed padding longhands, which must all be equal. */
function padding(el) {
  const cs = el.ownerDocument.defaultView.getComputedStyle(el);
  const sides = [
    cs.paddingTop,
    cs.paddingRight,
    cs.paddingBottom,
    cs.paddingLeft,
  ];
  expect(new Set(sides).size).toBe(1);
  return sides[0];
}

/** The `.pad` element inside a test element's shadow root. */
const padOf = (host) => host.shadowRoot.querySelector('.pad');

/**
 * Asserts `el`'s padding is `--kd-spacing-<step>`: the expected px, the
 * computed spacing token, and the computed `--kd-density-m` on `scope`.
 */
function expectPaddingFromScale(el, scope, step) {
  const spacing = prop(scope, `--kd-spacing-${step}`);
  expect(spacing).toBe(`${step}px`);
  expect(prop(scope, '--kd-density-m')).toBe(spacing);
  expect(padding(el)).toBe(spacing);
}

// --- test elements -----------------------------------------------------------

const PAD_CSS = `
  :host { display: block; }
  .pad { padding: var(--kd-density-m); }
`;

const sheetFrom = (css) => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  return sheet;
};

/** Open shadow root, `padding: var(--kd-density-m)`, no density styles. */
class DensityTestBox extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${PAD_CSS}</style><div class="pad"></div>`;
  }
}

const REGIONS_HTML = `
  <div class="pad" id="outside"></div>
  <div data-kd-density="compact">
    <div class="pad" id="in-compact"></div>
  </div>
  <div data-kd-density="dense">
    <div class="pad" id="in-dense"></div>
    <div data-kd-density="comfort">
      <div class="pad" id="comfort-in-dense"></div>
    </div>
  </div>
  <div data-kd-density="comfort">
    <div data-kd-density="dense">
      <div data-kd-density="compact">
        <div class="pad" id="compact-in-dense-in-comfort"></div>
      </div>
    </div>
  </div>
`;

/** Shadow root that includes `densityStyles` (a constructed stylesheet). */
class DensityTestModule extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [sheetFrom(densityStyles), sheetFrom(PAD_CSS)];
    root.innerHTML = REGIONS_HTML;
  }
}

/** Control: the same shadow content without `densityStyles`. */
class DensityTestNoModule extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [sheetFrom(PAD_CSS)];
    root.innerHTML = REGIONS_HTML;
  }
}

/**
 * Wraps a module host and a control host in its own shadow root, which has no
 * density styles, so document CSS can't match either host: only
 * `:host([data-kd-density])` from `densityStyles` can switch them.
 */
class DensityTestWrapper extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <density-test-module id="module-host"></density-test-module>
      <density-test-no-module id="control-host"></density-test-no-module>
    `;
  }
}

const define = (name, ctor) => {
  if (!customElements.get(name)) customElements.define(name, ctor);
};
define('density-test-box', DensityTestBox);
define('density-test-module', DensityTestModule);
define('density-test-no-module', DensityTestNoModule);
define('density-test-wrapper', DensityTestWrapper);

// --- iframes for breakpoints ---------------------------------------------------

/** Viewport widths: both extremes, and both sides of `md` (42rem = 672px). */
const WIDTHS = [
  { width: 320, bp: 'sm' },
  { width: 671, bp: 'sm' },
  { width: 672, bp: 'md' },
  { width: 1584, bp: 'max' },
];

const GRID_PROBES = `
  <div class="probe" id="plain"></div>
  <div data-kd-density="comfort"><div class="probe" id="comfort"></div></div>
  <div data-kd-density="compact"><div class="probe" id="compact"></div></div>
  <div data-kd-density="dense"><div class="probe" id="dense"></div></div>
  <div data-kd-density="compact">
    <div data-kd-density="comfort">
      <div class="probe" id="comfort-in-compact"></div>
    </div>
  </div>
  <div data-kd-density="dense">
    <div data-kd-density="comfort">
      <div class="probe" id="comfort-in-dense"></div>
    </div>
  </div>
`;

/**
 * A same-origin iframe `width` px wide with foundation's variables CSS (the
 * rules root.css ships) and the grid probes in its body. One iframe per width;
 * the tests switch the attribute on its <html>.
 */
async function frame(container, width) {
  const iframe = document.createElement('iframe');
  iframe.title = `Density grid probe, ${width}px`;
  iframe.style.cssText = `display:block;border:0;height:40px;width:${width}px`;
  iframe.srcdoc = `<!doctype html><html lang="en"><head><title>probe</title><style>${variablesCss}
.probe { display: grid; column-gap: var(--kd-grid-gap); }</style></head><body>${GRID_PROBES}</body></html>`;
  container.append(iframe);
  // Wait for the srcdoc document itself (not the initial about:blank, which
  // some browsers report as loaded first), then for a rendered frame.
  const deadline = Date.now() + 5000;
  const ready = () =>
    iframe.contentDocument?.readyState === 'complete' &&
    iframe.contentDocument.getElementById('plain');
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`iframe ${width}px not loaded`);
    await nextFrame();
  }
  await nextFrame();
  await nextFrame();
  const doc = iframe.contentDocument;
  // Proves the iframe's viewport really is this wide.
  expect(doc.documentElement.clientWidth).toBe(width);
  return doc;
}

/** Asserts a probe's `--kd-grid-gap` and the column gap it resolves to. */
function expectGap(doc, id, step) {
  const probe = doc.getElementById(id);
  expect(prop(probe, `--kd-spacing-${step}`)).toBe(`${step}px`);
  expect(prop(probe, '--kd-grid-gap')).toBe(`${step}px`);
  expect(
    doc.defaultView.getComputedStyle(probe).columnGap,
    `${id} column-gap`
  ).toBe(`${step}px`);
}

// --- stories -----------------------------------------------------------------

export default {
  title: 'Tests/Density cascade',
  tags: ['!dev', '!autodocs', 'test'],
  parameters: {
    // Test fixtures with no visible content; nothing for axe to check.
    a11y: { test: 'off' },
    controls: { disable: true },
  },
  beforeEach: () => {
    resetRoot();
    return resetRoot;
  },
};

export const GridGap = {
  render: () => html`<div class="frames" style="overflow: auto"></div>`,
  play: async ({ canvasElement, step }) => {
    const container = canvasElement.querySelector('.frames');

    for (const { width, bp } of WIDTHS) {
      const today = width >= 672 ? 32 : 16;
      const doc = await frame(container, width);
      const root = doc.documentElement;

      await step(`${width}px (${bp}): no attribute`, async () => {
        expect(prop(root, '--kd-current-breakpoint')).toBe(bp);
        expectGap(doc, 'plain', today);
        expectGap(doc, 'comfort', today);
        expectGap(doc, 'compact', 16);
        expectGap(doc, 'dense', 16);
        // D-019: nested Comfort restores today's responsive gap.
        expectGap(doc, 'comfort-in-compact', today);
        expectGap(doc, 'comfort-in-dense', today);
      });

      for (const mode of MODES) {
        await step(`${width}px (${bp}): <html ${ATTR}="${mode}">`, async () => {
          root.setAttribute(ATTR, mode);
          const gap = mode === 'comfort' ? today : 16;
          expectGap(doc, 'plain', gap);
          expectGap(doc, 'comfort', today);
          expectGap(doc, 'compact', 16);
          expectGap(doc, 'dense', 16);
          expectGap(doc, 'comfort-in-compact', today);
          expectGap(doc, 'comfort-in-dense', today);
          root.removeAttribute(ATTR);
        });
      }
      container.replaceChildren();
    }
  },
};

/** A block-fallback and a flex-fallback subtitle probe, ids `id` and `id-flex`. */
const subtitle = (id, style = '') => html`
  <span class="density-test-subtitle" id=${id} style=${style}>${id}</span>
  <span class="density-test-subtitle-flex" id="${id}-flex" style=${style}
    >${id}</span
  >
`;

const OPT_IN = '--kd-density-subtitle-display: block';

export const SubtitleDisplay = {
  render: () => html`
    <style>
      .density-test-subtitle {
        display: var(--kd-density-subtitle-display, block);
      }
      .density-test-subtitle-flex {
        display: var(--kd-density-subtitle-display, flex);
      }
    </style>
    ${subtitle('plain')}
    <div data-kd-density="comfort">${subtitle('comfort')}</div>
    <div data-kd-density="compact">
      ${subtitle('compact')} ${subtitle('optin-compact', OPT_IN)}
      <div data-kd-density="comfort">${subtitle('comfort-in-compact')}</div>
    </div>
    <div data-kd-density="dense">
      ${subtitle('dense')} ${subtitle('optin-dense', OPT_IN)}
      <div data-kd-density="comfort">${subtitle('comfort-in-dense')}</div>
    </div>
  `,
  play: async ({ canvasElement, step }) => {
    // Spans are inline by default, so `block` or `flex` can only come from the
    // fallback; the flex probe tells the fallback apart from `initial`.
    const display = (id) =>
      getComputedStyle(canvasElement.querySelector(`#${id}`)).display;

    /** Both probes show their fallback, or both are `none`. */
    const expectShown = (id, shown) => {
      expect(display(id), id).toBe(shown ? 'block' : 'none');
      expect(display(`${id}-flex`), `${id}-flex`).toBe(shown ? 'flex' : 'none');
    };

    const expectRegions = () => {
      expectShown('comfort', true);
      expectShown('compact', false);
      expectShown('dense', false);
      expectShown('comfort-in-compact', true);
      expectShown('comfort-in-dense', true);
      // D-018 opt-in: an override keeps the subtitle visible.
      for (const id of ['optin-compact', 'optin-dense']) {
        expect(display(id), id).toBe('block');
        expect(display(`${id}-flex`), `${id}-flex`).toBe('block');
      }
    };

    await step('no attribute', async () => {
      expectShown('plain', true);
      expectRegions();
    });

    for (const mode of MODES) {
      await step(`<html ${ATTR}="${mode}">`, async () => {
        document.documentElement.setAttribute(ATTR, mode);
        expectShown('plain', mode === 'comfort');
        expectRegions();
        resetRoot();
      });
    }
  },
};

export const CustomElementPadding = {
  render: () => html`
    <div id="grandparent">
      <div id="parent">
        <density-test-box id="host"></density-test-box>
      </div>
    </div>
  `,
  play: async ({ canvasElement, step }) => {
    const host = canvasElement.querySelector('#host');
    const pad = padOf(host);
    const levels = {
      host,
      parent: canvasElement.querySelector('#parent'),
      grandparent: canvasElement.querySelector('#grandparent'),
      html: document.documentElement,
    };

    await step('no attribute: Comfort, 16px', async () => {
      expectPaddingFromScale(pad, host, 16);
    });

    for (const [level, el] of Object.entries(levels)) {
      for (const mode of MODES) {
        await step(`${ATTR}="${mode}" on ${level}`, async () => {
          el.setAttribute(ATTR, mode);
          expectPaddingFromScale(pad, host, SCALE[mode].m);
          el.removeAttribute(ATTR);
          expectPaddingFromScale(pad, host, 16);
        });
      }
    }
  },
};

export const SpacingScale = {
  render: () => html`<density-test-box id="host"></density-test-box>`,
  play: async ({ canvasElement, step }) => {
    const host = canvasElement.querySelector('#host');

    for (const mode of [null, ...MODES]) {
      await step(mode ? `${ATTR}="${mode}"` : 'no attribute', async () => {
        if (mode) host.setAttribute(ATTR, mode);
        for (const [token, n] of Object.entries(SCALE[mode || 'comfort'])) {
          const spacing = prop(host, `--kd-spacing-${n}`);
          expect(spacing).toBe(`${n}px`);
          expect(prop(host, `--kd-density-${token}`), token).toBe(spacing);
        }
        host.removeAttribute(ATTR);
      });
    }
  },
};

export const Nesting = {
  render: () => html`
    <div data-kd-density="comfort">
      <density-test-box id="in-comfort"></density-test-box>
      <div data-kd-density="dense">
        <density-test-box id="in-dense"></density-test-box>
        <div data-kd-density="compact">
          <density-test-box id="in-compact"></density-test-box>
          <density-test-box
            id="comfort-host"
            data-kd-density="comfort"
          ></density-test-box>
        </div>
      </div>
    </div>
  `,
  play: async ({ canvasElement, step }) => {
    const box = (id) => canvasElement.querySelector(`#${id}`);
    const expectBox = (id, n) =>
      expectPaddingFromScale(padOf(box(id)), box(id), n);

    await step('Comfort > Dense > Compact: innermost wins', async () => {
      expectBox('in-comfort', 16);
      expectBox('in-dense', 4);
      expectBox('in-compact', 8);
    });

    await step('Comfort on a host inside Compact restores 16px', async () => {
      expectBox('comfort-host', 16);
    });

    await step('<html> attribute never overrides a nearer one', async () => {
      for (const mode of MODES) {
        document.documentElement.setAttribute(ATTR, mode);
        expectBox('in-comfort', 16);
        expectBox('in-dense', 4);
        expectBox('in-compact', 8);
      }
      resetRoot();
    });
  },
};

export const ShadowModule = {
  render: () => html`
    <density-test-module id="module"></density-test-module>
    <density-test-no-module id="control"></density-test-no-module>
    <density-test-wrapper id="wrapper"></density-test-wrapper>
  `,
  play: async ({ canvasElement, step }) => {
    const module = canvasElement.querySelector('#module');
    const control = canvasElement.querySelector('#control');
    const wrapper = canvasElement.querySelector('#wrapper');
    const moduleHost = wrapper.shadowRoot.querySelector('#module-host');
    const controlHost = wrapper.shadowRoot.querySelector('#control-host');
    const inside = (host, id) => host.shadowRoot.querySelector(`#${id}`);

    await step('regions inside the shadow root switch mode', async () => {
      expectPaddingFromScale(inside(module, 'outside'), module, 16);
      const cases = [
        ['in-compact', 8],
        ['in-dense', 4],
        ['comfort-in-dense', 16],
        ['compact-in-dense-in-comfort', 8],
      ];
      for (const [id, n] of cases) {
        const el = inside(module, id);
        expect(prop(el, '--kd-density-m'), id).toBe(
          prop(el, `--kd-spacing-${n}`)
        );
        expect(padding(el), id).toBe(`${n}px`);
      }
    });

    await step(
      'control: without densityStyles, regions do not switch',
      async () => {
        for (const id of [
          'in-compact',
          'in-dense',
          'compact-in-dense-in-comfort',
        ]) {
          expect(padding(inside(control, id)), id).toBe('16px');
        }
      }
    );

    await step(
      '<html> mode reaches the shadow root; regions still win',
      async () => {
        document.documentElement.setAttribute(ATTR, 'dense');
        expect(padding(inside(module, 'outside'))).toBe('4px');
        expect(padding(inside(module, 'in-compact'))).toBe('8px');
        expect(padding(inside(module, 'comfort-in-dense'))).toBe('16px');
        resetRoot();
      }
    );

    for (const mode of MODES) {
      await step(
        `:host([${ATTR}="${mode}"]) inside another shadow root`,
        async () => {
          // Document CSS can't match these hosts; only :host() can.
          moduleHost.setAttribute(ATTR, mode);
          controlHost.setAttribute(ATTR, mode);
          expectPaddingFromScale(
            inside(moduleHost, 'outside'),
            moduleHost,
            SCALE[mode].m
          );
          expect(padding(inside(controlHost, 'outside'))).toBe('16px');
          moduleHost.removeAttribute(ATTR);
          controlHost.removeAttribute(ATTR);
          expect(padding(inside(moduleHost, 'outside'))).toBe('16px');
        }
      );
    }

    await step(`:host([${ATTR}]) on a light-DOM host`, async () => {
      module.setAttribute(ATTR, 'compact');
      expectPaddingFromScale(inside(module, 'outside'), module, 8);
      expect(padding(inside(module, 'in-dense'))).toBe('4px');
      module.removeAttribute(ATTR);
    });
  },
};

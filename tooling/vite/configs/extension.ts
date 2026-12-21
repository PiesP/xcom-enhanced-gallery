import { readFileSync } from 'node:fs';
import { galleryTemplateCompiler } from '../plugins/gallery-static-template.ts';
import { resolve } from 'node:path';
import type { Plugin, UserConfig } from 'vite';
import solidPlugin from 'vite-plugin-solid';
import { copyExtensionAssetsPlugin } from '../plugins/copy-extension-assets.ts';
import { cssInlinePlugin } from '../plugins/css-inline.ts';
import { enforceIifePlugin } from '../plugins/enforce-iife.ts';
import { moduleFootprintPlugin } from '../plugins/module-footprint.ts';
import { getVersionFromPackageJson } from '../utils/version.ts';

export type ExtensionBrowser = 'chrome' | 'firefox';

interface ExtensionTarget {
  buildTarget: string;
  inlineBackgroundCss: boolean;
  manifestFile: string;
  outDir: string;
}

const root = resolve(import.meta.dirname, '..', '..', '..');
const targets: Record<ExtensionBrowser, ExtensionTarget> = {
  chrome: {
    buildTarget: 'chrome117',
    inlineBackgroundCss: false,
    manifestFile: 'manifest.json',
    outDir: resolve(root, 'dist-extension'),
  },
  firefox: {
    buildTarget: 'firefox128',
    inlineBackgroundCss: true,
    manifestFile: 'manifest.firefox.json',
    outDir: resolve(root, 'dist-extension-firefox'),
  },
};

function extensionPlugins(): Plugin[] {
  return [
    solidPlugin({
      babel: { plugins: [galleryTemplateCompiler] },
      solid: {
        omitNestedClosingTags: true,
      },
    }),
  ];
}

function sharedConfig(
  browser: ExtensionBrowser,
  content = false
): Pick<UserConfig, 'define' | 'logLevel' | 'resolve' | 'root'> {
  const version = getVersionFromPackageJson();
  if (!version) {
    throw new Error('package.json does not define a valid version.');
  }

  return {
    root,
    resolve: {
      tsconfigPaths: true,
    },
    define: {
      __CRC32_WASM__: JSON.stringify(
        browser === 'chrome' && content
          ? readFileSync(resolve(root, 'src/shared/external/zip/crc32.wasm'), 'base64')
          : ''
      ),
      __DEV__: JSON.stringify(false),
      __FIREFOX_EXTENSION__: JSON.stringify(browser === 'firefox'),
      __VERSION__: JSON.stringify(version),
    },
    logLevel: 'warn',
  };
}

export function extensionBackgroundConfig(browser: ExtensionBrowser): UserConfig {
  const target = targets[browser];
  const plugins = extensionPlugins();
  plugins.push(
    copyExtensionAssetsPlugin({
      root,
      outDir: target.outDir,
      manifestFile: target.manifestFile,
      chromeWorker: browser === 'chrome',
    })
  );
  plugins.push(moduleFootprintPlugin(`${browser}-background`));
  if (target.inlineBackgroundCss) {
    plugins.push(cssInlinePlugin());
  }

  return {
    ...sharedConfig(browser),
    plugins,
    build: {
      outDir: target.outDir,
      emptyOutDir: true,
      sourcemap: false,
      minify: false,
      target: [target.buildTarget],
      lib: {
        entry: [resolve(root, 'src/extension/background.ts')],
        formats: ['es'],
        fileName: (_format, entryName) => `${entryName}.js`,
      },
      rolldownOptions: {
        output: {
          entryFileNames: 'background.js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash].[ext]',
        },
      },
    },
  };
}

export function extensionContentConfig(browser: ExtensionBrowser): UserConfig {
  const target = targets[browser];

  return {
    ...sharedConfig(browser, true),
    plugins: [
      ...extensionPlugins(),
      cssInlinePlugin(),
      enforceIifePlugin(browser),
      moduleFootprintPlugin(`${browser}-content`),
    ],
    build: {
      outDir: target.outDir,
      emptyOutDir: false,
      sourcemap: false,
      minify: false,
      target: [target.buildTarget],
      lib: {
        name: 'XEG',
        entry: [resolve(root, 'src/extension/content.ts')],
        formats: ['iife'],
        fileName: (_format, entryName) => `${entryName}.js`,
      },
      rolldownOptions: {
        output: {
          entryFileNames: 'content.js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash].[ext]',
        },
      },
    },
  };
}

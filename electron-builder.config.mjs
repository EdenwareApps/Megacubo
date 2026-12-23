import { readFileSync, writeFileSync, unlinkSync, existsSync, renameSync, statSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { execSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const packageJson = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8'));
const { name, version, description, author } = packageJson;

export default {
  appId: 'tv.megacubo.app',
  productName: 'Megacubo',
  copyright: `Copyright © ${new Date().getFullYear()} ${author.name}`,
  npmRebuild: false,
  nodeGypRebuild: false,
  buildDependenciesFromSource: false,
  // Settings to prevent automatic inclusion of dependencies

  files: [
    // Arquivos JavaScript compilados essenciais
    'www/nodejs/dist/main.js',
    'www/nodejs/dist/electron.js',
    'www/nodejs/dist/preload.js',
    'www/nodejs/dist/worker.js',
    'www/nodejs/dist/updater-worker.js',
    'www/nodejs/dist/EPGManager.js',
    'www/nodejs/dist/mpegts-processor-worker.js',
    'www/nodejs/dist/premium.js',

    // Arquivos Svelte compilados
    'www/nodejs/dist/App.js',
    'www/nodejs/dist/capacitor.js',

    // Essential data
    'www/nodejs/dist/dayjs-locale/**',
    'www/nodejs/dist/defaults/**',

    // Source files and configuration
    'www/nodejs/main.mjs',
    'www/nodejs/package.json',
    'www/nodejs/lang/**/*',
    'www/nodejs/modules/**/*',
    'www/nodejs/renderer/**/*',
    'www/nodejs/data/**',

    // Critical exclusions
    '!www/nodejs/dist/electron.js.map',
    '!www/nodejs/dist/main.js.map',
    '!www/nodejs/dist/preload.js.map',
    '!www/nodejs/dist/*.worker.js.map',
    '!www/nodejs/modules/smart-recommendations/trias/**/*',

    // AGGRESSIVE disk space exclusions
    '!android/**',  // Exclude complete android directory
    '!**/android/**',  // Exclude ANY android folder anywhere
    '!releases/**',  // Exclude releases (APKs, old builds)
    '!premium_files/**',  // Exclude premium files not needed for build
    '!dist_optimized/**',  // Exclude old optimized builds
    '!patches/**',  // Exclude patches
    '!assets/**',  // Exclude unused assets in Electron
    '!build/**',  // Exclude build folder (except what we need)
    '!build/cast_channel.proto',  // KEEP only this necessary file
    '!build/ffmpeg/**',  // KEEP FFmpeg

    // Native library exclusions
    '!**/*.so',  // Exclude Linux native libraries (.so)
    '!**/*.dylib',  // Exclude macOS libraries (.dylib)
    '!**/*.dll',  // Exclude Windows libraries (.dll) - only necessary ones will be included
    '!**/*.a',  // Exclude static libraries
    '!**/*.lib',  // Exclude Windows libraries

    // Development exclusions
    '!node_modules/**',  // Exclude ANY node_modules from root
    '!**/build/**',  // Exclude unnecessary build folders
    '!www/nodejs/dist/node_modules/**',  // Exclude ALL node_modules dependencies
    '!**/*.map',  // Exclude source maps
    '!**/*.ts',  // Exclude TypeScript files
    '!**/*.test.*',  // Exclude test files
    '!docs/**',  // Exclude documentation
    '!*.md',  // Exclude markdown files
    '!*.cmd',  // Exclude command scripts
    '!*.bat',  // Exclude batch files
    '!*.log',  // Exclude log files
    '!*.txt',  // Exclude non-essential text files
    '!*.aar',  // Exclude Android .aar files
    '!*.apk',  // Exclude Android .apk files
    '!*.zip',  // Exclude ZIP files
    '!*.exe',  // Exclude Windows executables (except necessary ones)
    '!fmpeg-kit-16KB-6.0.aar',  // Exclude specific FFmpeg Android file
    '!fnr.exe',  // Excluir Find and Replace tool
  ],

  // Platform-specific settings

  win: {
    target: [
      {
        target: 'nsis',
        arch: ['x64']
      },
      {
        target: 'msi',
        arch: ['x64']
      }
    ],
    verifyUpdateCodeSignature: false
  },

  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    deleteAppDataOnUninstall: false,
    runAfterFinish: true,
    include: null,
    script: null
  },

  linux: {
    icon: 'www/nodejs/default_icon.png'
  },

  mac: {
    target: [
      {
        target: 'dmg',
        arch: ['x64', 'arm64']
      },
      {
        target: 'zip',
        arch: ['x64', 'arm64']
      }
    ],
    icon: 'www/nodejs/default_icon.icns',
    category: 'public.app-category.video',
    darkModeSupport: true,
    hardenedRuntime: false,
    gatekeeperAssess: false
  },

  // Simplified hook - since node_modules is already excluded, this hook has limited effect
  // but it can be useful for other file types
  onNodeModuleFile: (file) => {
    // As node_modules is excluded in the files configuration,
    // this hook has little effect, but we keep it for safety
      return 'exclude';
  },
  // Build hooks (optimized solution)
  beforeBuild: async (context) => {
    console.log('🔨 Starting Megacubo build...');
    console.log('📦 Platform:', context.platform.nodeName);
    console.log('🏗️ Architecture:', context.arch);
    console.log('📋 Build type:', context.targets.map(t => t.name).join(', '));
  },

  afterPack: async (context) => {
    console.error('🔥🔥🔥 AFTERPACK HOOK EXECUTED! 🔥🔥🔥');
    console.error('✅ Build finished - optimized files!');
    console.error('🔍 DEBUG: afterPack hook called with context:', {
      platform: context.platform?.nodeName,
      appOutDir: context.appOutDir,
      electronDistPath: context.electronDistPath
    });

    // Compile premium.js to bytecode using Electron (ensures compatibility)
    console.log('🔒 Compiling premium.js to bytecode using Electron runtime...');

    const appOutDir = context.appOutDir;
    const premiumJsPath = join(appOutDir, 'dist', 'premium.js');
    const premiumJscPath = join(appOutDir, 'dist', 'premium.jsc');

    if (existsSync(premiumJsPath)) {
      try {
        const electronExecutable = context.electronDistPath
          ? context.electronPlatformName === 'darwin'
            ? join(context.electronDistPath, 'Electron.app', 'Contents', 'MacOS', 'Electron')
            : join(context.electronDistPath, context.electronPlatformName === 'win32' ? 'electron.exe' : 'electron')
          : context.electronPlatformName === 'darwin'
            ? join(appOutDir, 'Megacubo.app', 'Contents', 'MacOS', 'Megacubo')
            : join(appOutDir, context.electronPlatformName === 'win32' ? 'Megacubo.exe' : 'megacubo');

        if (!existsSync(electronExecutable)) {
          throw new Error(`Electron executable not found: ${electronExecutable}`);
        }

        console.log(`  📍 Electron executable: ${electronExecutable}`);
        console.log(`  📁 App directory: ${appOutDir}`);

        // Use Electron to compile bytenode (ensures V8 compatibility)
        const compileCommand = `"${electronExecutable}" -e "
          const path = require('path');
          const bytenode = require(path.join(process.cwd(), 'dist', 'node_modules', 'bytenode'));
          const premiumPath = path.join(process.cwd(), 'dist', 'premium.js');
          const jscPath = path.join(process.cwd(), 'dist', 'premium.jsc');
          bytenode.compileFile(premiumPath, jscPath);
          console.log('✅ premium.jsc compiled successfully with Electron');
        "`;

        console.log('  🔨 Running bytenode compilation...');
        execSync(compileCommand, {
          cwd: appOutDir,
          stdio: 'inherit',
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
        });

        // Verify compilation succeeded and produced non-empty bytecode
        if (existsSync(premiumJscPath) && statSync(premiumJscPath).size > 0) {
          // Remove the original JavaScript file
          unlinkSync(premiumJsPath);
          console.log('  ✅ Premium bytecode protection applied successfully');
          console.log('  🗑️ Original premium.js removed from distribution');
        } else {
          throw new Error('premium.jsc was not created');
        }

      } catch (error) {
        // Fail closed: never ship Premium source in clear text.
        throw new Error('Failed to compile premium.jsc with Electron: ' + error.message);
      }
    } else {
      console.log('ℹ️ premium.js not present in app output; skipping Premium bytecode compilation.');
    }
    if (existsSync(premiumJsPath) || existsSync(premiumJsPath + '.map')) {
      throw new Error('Premium source or sourcemap remains in app output; refusing to build');
    }

    // Fix AppImage sandbox issues on Linux by creating a wrapper script
    if (context.electronPlatformName === 'linux') {
      console.log('  🛠️ Creating AppImage sandbox fix wrapper...');

      const appOutDir = context.appOutDir;
      const electronBinPath = join(appOutDir, 'megacubo'); // Default electron executable name

      // Create a wrapper script that launches electron with --no-sandbox
      const wrapperScript = `#!/bin/bash
# AppImage wrapper to fix sandbox issues on Linux VMs
export ELECTRON_DISABLE_SANDBOX=1
export ELECTRON_NO_SANDBOX=1
export DISABLE_SANDBOX=1

# Get the directory where this script is located
DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

# Launch electron with sandbox disabled
exec "\${DIR}/megacubo.original" --no-sandbox --disable-dev-shm-usage --disable-gpu-sandbox "$@"
`;

      const wrapperPath = join(appOutDir, 'megacubo-wrapper');
      writeFileSync(wrapperPath, wrapperScript, { mode: 0o755 }); // Make executable

      // Replace the original executable with the wrapper
      try {
        renameSync(electronBinPath, electronBinPath + '.original');
        renameSync(wrapperPath, electronBinPath);
        console.log('  ✅ AppImage sandbox fix applied successfully');
        console.log('  📝 Original electron binary backed up as megacubo.original');
      } catch (error) {
        console.error('  ❌ Failed to apply sandbox fix:', error.message);
      }
    }
  },

  afterAllArtifactBuild: async (buildResult) => {
    console.log('🎯 All artifacts built - fixing AppImage sandbox issues...');

    // buildResult is a BuildResult object, artifactPaths is the array
    const appImageArtifacts = buildResult.artifactPaths.filter(artifact =>
      artifact.endsWith('.AppImage')
    );

    if (appImageArtifacts.length > 0) {
      console.log(`  📦 Found ${appImageArtifacts.length} AppImage(s) to fix`);

      for (const artifactPath of appImageArtifacts) {
        console.log(`  🔧 Fixing sandbox in: ${artifactPath}`);

          try {
            // Make AppImage executable
          execSync(`chmod +x "${artifactPath}"`, { stdio: 'inherit' });

            // Create a temporary directory for extraction
            const tempDir = `/tmp/appimage-fix-${Date.now()}`;
            execSync(`mkdir -p "${tempDir}"`, { stdio: 'inherit' });

            // Extract AppImage
          execSync(`"${artifactPath}" --appimage-extract`, { cwd: tempDir, stdio: 'inherit' });

            // Create wrapper script in extracted directory
            const wrapperScript = `#!/bin/bash
# Fixed AppImage wrapper for sandbox issues
export ELECTRON_DISABLE_SANDBOX=1
export ELECTRON_NO_SANDBOX=1
export DISABLE_SANDBOX=1
exec "./AppRun" --no-sandbox --disable-dev-shm-usage --disable-gpu-sandbox "$@"
`;

            writeFileSync(join(tempDir, 'squashfs-root', 'AppRun-fixed'), wrapperScript);
            execSync(`chmod +x "${tempDir}/squashfs-root/AppRun-fixed"`, { stdio: 'inherit' });

            // Backup original and replace
            execSync(`mv "${tempDir}/squashfs-root/AppRun" "${tempDir}/squashfs-root/AppRun.original"`, { stdio: 'inherit' });
            execSync(`cp "${tempDir}/squashfs-root/AppRun-fixed" "${tempDir}/squashfs-root/AppRun"`, { stdio: 'inherit' });

            // Repack AppImage (need appimagetool)
            try {
              execSync(`which appimagetool`, { stdio: 'pipe' });
            execSync(`appimagetool "${tempDir}/squashfs-root" "${artifactPath}.fixed"`, { stdio: 'inherit' });
            execSync(`mv "${artifactPath}.fixed" "${artifactPath}"`, { stdio: 'inherit' });
            console.log(`  ✅ AppImage sandbox fixed with appimagetool: ${artifactPath}`);
            } catch (appimagetoolError) {
              // Fallback: try mksquashfs + elf binary modification
              console.log('  ⚠️ appimagetool not found, trying alternative method...');

              // Create new squashfs
              execSync(`mksquashfs "${tempDir}/squashfs-root" "${tempDir}/appimage.squashfs" -comp xz -all-root`, { stdio: 'inherit' });

              // This is complex - for now, just create a wrapper outside the AppImage
              const externalWrapper = `#!/bin/bash
# External wrapper for AppImage sandbox fix
export ELECTRON_DISABLE_SANDBOX=1
export ELECTRON_NO_SANDBOX=1
export DISABLE_SANDBOX=1
exec "${artifactPath}" --no-sandbox --disable-dev-shm-usage --disable-gpu-sandbox "$@"
`;

            const wrapperPath = `${artifactPath}.wrapper`;
              writeFileSync(wrapperPath, externalWrapper);
              execSync(`chmod +x "${wrapperPath}"`, { stdio: 'inherit' });

              console.log(`  ✅ Created external wrapper: ${wrapperPath}`);
            console.log(`  📝 Use ./${artifactPath.split('/').pop()}.wrapper instead of ./${artifactPath.split('/').pop()}`);
            }

            // Cleanup
            execSync(`rm -rf "${tempDir}"`, { stdio: 'inherit' });

          } catch (error) {
            console.error(`  ❌ Failed to fix AppImage: ${error.message}`);
          }
        }
      }
  }
};





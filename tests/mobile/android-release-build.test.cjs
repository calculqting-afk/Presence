const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { AndroidUpdateArtifactService } = require('../../tools/android-update-artifact.cjs');

for (const [flag, variant, task] of [
  ['--release', 'release', 'assembleRelease'],
  ['--beta', 'beta', 'assembleBeta'],
  [undefined, 'debug', 'assembleDebug'],
]) {
  test(`Android build command selects ${variant} and packages that variant's APK`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'presence-build-command-'));
    try {
      const java = path.join(root, '.android-tools/jdk21/test-jdk/bin');
      fs.mkdirSync(java, { recursive: true });
      fs.writeFileSync(path.join(java, 'java.exe'), 'fixture');
      let command;
      const runtime = {
        argv: ['node', 'build-android.cjs', ...(flag ? [flag] : [])],
        platform: 'win32',
        env: {},
      };
      vm.runInNewContext(fs.readFileSync(path.resolve('tools/build-android.cjs'), 'utf8'), {
        __dirname: path.join(root, 'tools'),
        process: runtime,
        console: { error: (message) => assert.fail(message) },
        require(name) {
          if (name === './android-update-artifact.cjs') return { AndroidUpdateArtifactService };
          if (name === 'node:child_process')
            return {
              spawnSync(_executable, args) {
                command = args.join(' ');
                const directory = path.join(root, 'android/app/build/outputs/apk', variant);
                fs.mkdirSync(directory, { recursive: true });
                fs.writeFileSync(path.join(directory, `app-${variant}.apk`), variant);
                fs.writeFileSync(
                  path.join(directory, 'output-metadata.json'),
                  JSON.stringify({
                    applicationId: 'io.github.calculatingafk.presence',
                    elements: [
                      { versionCode: 61, versionName: '1.9.0', outputFile: `app-${variant}.apk` },
                    ],
                  })
                );
                return { status: 0 };
              },
            };
          return require(name);
        },
      });
      assert.equal(runtime.exitCode, 0);
      assert.ok(command.endsWith(task), command);
      assert.equal(
        fs.readFileSync(
          path.join(root, 'android/app/build/outputs/apk', variant, 'Presence.apk'),
          'utf8'
        ),
        variant
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const fromApp = createRequire(import.meta.url);
const fromExpo = createRequire(fromApp.resolve('expo/package.json'));
const switchScript = join(
  dirname(fromExpo.resolve('expo-modules-autolinking/package.json')),
  'scripts/ios/replace-xcframework.js',
);

test('Pod 재설치로 링크가 바뀌면 이전 빌드 기록이 같아도 올바른 iOS 라이브러리를 연결한다', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hwaso-ios-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pods = join(root, 'Pods', 'ExpoImage');
  const source = join(root, 'spm-deps', 'SDWebImage');
  const link = join(pods, 'SDWebImage.xcframework');
  const framework = (config: string) => join(source, config, 'SDWebImage.xcframework');
  mkdirSync(pods, { recursive: true });
  for (const config of ['debug', 'release']) mkdirSync(framework(config), { recursive: true });

  const build = (config: 'debug' | 'release') => {
    execFileSync(process.execPath, [
      switchScript,
      '-c',
      config,
      '-m',
      'ExpoImage',
      '-x',
      pods,
      '--shared',
      `SDWebImage:${source}`,
    ]);
    assert.equal(realpathSync(link), realpathSync(framework(config)));
  };

  build('release');
  // pod install은 링크만 다시 만들고 이전 Release 기록을 남긴다.
  unlinkSync(link);
  symlinkSync(framework('debug'), link, 'dir');
  build('release');
  build('release');
  build('debug');
  build('release');
});

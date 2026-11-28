import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = join(root, 'scripts/prepare-android-signing.mjs');

async function temporary(t) {
    const directory = await mkdtemp(join(tmpdir(), 'tipsy-android-signing-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

function signing(directory, overrides = {}) {
    const properties = join(directory, 'keystore.properties');
    const keystore = join(directory, 'upload-keystore.jks');
    const result = spawnSync(process.execPath, [script, properties, keystore], {
        cwd: root, encoding: 'utf8', env: {
            ...process.env,
            ANDROID_KEYSTORE_BASE64: Buffer.from('测试签名文件').toString('base64'),
            ANDROID_KEYSTORE_PASSWORD: 'store-password',
            ANDROID_KEY_ALIAS: 'upload',
            ANDROID_KEY_PASSWORD: 'key-password',
            ...overrides,
        },
    });
    return { ...result, properties, keystore };
}

test('缺少任意签名 secret 时明确失败，且不生成签名文件', async t => {
    for (const name of ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']) {
        const directory = await temporary(t);
        const result = signing(directory, { [name]: '' });
        assert.ifError(result.error);
        assert.notEqual(result.status, 0);
        assert.ok(result.stderr.includes(name), result.stderr);
        await assert.rejects(readFile(result.properties), { code: 'ENOENT' });
        await assert.rejects(readFile(result.keystore), { code: 'ENOENT' });
    }
});

test('签名配置保留空白、反斜杠和中文，且正确解码换行 Base64', async t => {
    const directory = await temporary(t);
    const result = signing(directory, {
        ANDROID_KEYSTORE_BASE64: `\r\n${Buffer.from('测试签名文件').toString('base64')}\n`,
        ANDROID_KEYSTORE_PASSWORD: ' 密\\钥\t:=#!\n',
        ANDROID_KEY_ALIAS: ' 上传别名',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal((await readFile(result.keystore)).toString('utf8'), '测试签名文件');
    const properties = await readFile(result.properties, 'utf8');
    assert.ok(properties.includes('storePassword=\\u0020\\u5bc6\\u005c\\u94a5\\u0009:=#!\\u000a\n'), properties);
    assert.ok(properties.includes('keyAlias=\\u0020\\u4e0a\\u4f20\\u522b\\u540d\n'), properties);
    assert.ok(properties.includes('keyPassword=key-password\n'));
    assert.ok(!properties.includes('密'));
});

test('损坏的 Base64 不会被静默解码为密钥', async t => {
    const directory = await temporary(t);
    const result = signing(directory, { ANDROID_KEYSTORE_BASE64: 'not-a-keystore%%%' });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ANDROID_KEYSTORE_BASE64/);
    await assert.rejects(readFile(result.keystore), { code: 'ENOENT' });
});

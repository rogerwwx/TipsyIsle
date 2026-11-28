import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

try {
    const [propertiesFile, keystoreFile] = process.argv.slice(2);
    if (!propertiesFile || !keystoreFile) throw new Error('需要指定签名配置和临时密钥文件路径。');
    const names = ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'];
    const missing = names.filter(name => !process.env[name]);
    if (missing.length) throw new Error(`release 构建缺少 Actions secrets：${missing.join('、')}。`);

    const base64 = process.env.ANDROID_KEYSTORE_BASE64.replace(/\s/g, '');
    const bytes = Buffer.from(base64, 'base64');
    if (!bytes.length || bytes.toString('base64') !== base64) {
        throw new Error('ANDROID_KEYSTORE_BASE64 不是有效的标准 Base64。');
    }
    if (existsSync(propertiesFile) || existsSync(keystoreFile)) throw new Error('签名文件已存在，拒绝覆盖。');

    // Gradle 使用 Properties.load(InputStream)，需转义空白、反斜杠及非 ASCII 字符。
    const property = value => value.replace(/[^\x21-\x5b\x5d-\x7e]/g, character =>
        `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
    const values = {
        storeFile: resolve(keystoreFile),
        storePassword: process.env.ANDROID_KEYSTORE_PASSWORD,
        keyAlias: process.env.ANDROID_KEY_ALIAS,
        keyPassword: process.env.ANDROID_KEY_PASSWORD,
    };
    writeFileSync(keystoreFile, bytes, { flag: 'wx', mode: 0o600 });
    writeFileSync(propertiesFile, Object.entries(values).map(([key, value]) => `${key}=${property(value)}\n`).join(''), {
        encoding: 'utf8', flag: 'wx', mode: 0o600,
    });
    console.log('已准备 release 签名配置。');
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}

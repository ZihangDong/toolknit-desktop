// Feature-local copy stays in the lazy crypto chunk.
const EN = {
  '返回首页':'Back to home', '网页版本':'Web app', '支持作者':'Support the author',
  '窗口与设置':'Window and settings', '窗口控制':'Window controls', '设置':'Settings',
  '最小化':'Minimize', '最大化':'Maximize', '关闭':'Close',
  '安全算法':'Crypto', '工作台':'workbench',
  '从摘要、编码到加密和密钥生成，所有运算都在本机完成。':'Hash, encode, encrypt and generate keys locally.',
  '密钥、密码和结果不会保存，关闭页面立即清除。':'Keys, passwords and results are cleared when you close this tool.',
  '选择算法':'Choose an algorithm', '按哈希、对称或非对称分类。':'Browse hashes, symmetric and asymmetric algorithms.',
  '配置参数':'Configure parameters', '严格校验字节长度和编码格式。':'Byte lengths and encodings are validated.',
  '执行并清理':'Run and clear', '独立线程计算，支持取消。':'Runs in a worker, with cancellation.',
  '算法导航':'Algorithms', '哈希':'Hashes', '对称加密':'Symmetric encryption', '非对称加密':'Asymmetric encryption',
  '全家桶':'family', '本地就绪':'Ready locally', '正在计算...':'Computing...',
  '输入内容后在独立线程中实时计算摘要。':'Enter text to calculate hashes in a worker.',
  '输入内容后在独立线程中实时计算结果。':'Enter text to calculate results in a worker.',
  '一次流式扫描生成多种文件摘要。':'Calculate multiple hashes in one streaming pass.',
  '严格按字节长度校验密钥与 IV，不会自动补零或截断。':'Key and IV byte lengths are validated without padding or truncation.',
  '密钥仅存在当前页面，关闭工具立即清除。':'Keys stay in this session and are cleared when the tool closes.',
  '仅用于兼容验证':'For compatibility checks only',
  '该算法已不适合密码保护、签名或新系统设计。':'This algorithm is unsuitable for passwords, signatures or new systems.',
  'SHA-1 已不适合签名、证书或安全校验；新场景请使用 SHA-256 或更高版本。':'SHA-1 is unsuitable for signatures, certificates or security checks. Use SHA-256 or stronger.',
  '当前 RSA 配置仅用于兼容验证':'This RSA configuration is for compatibility only',
  'PKCS#1 v1.5 仅用于兼容旧系统；新场景应使用 RSA-OAEP，并选择至少 2048 位密钥。':'PKCS#1 v1.5 is for legacy systems. Use RSA-OAEP with at least 2048-bit keys for new systems.',
  'RSA 512/1024 位密钥已不满足现代安全要求，请选择 2048 或 4096 位。':'RSA 512/1024-bit keys no longer meet modern requirements. Choose 2048 or 4096 bits.',
  '已选择旧摘要算法':'Legacy hashes selected',
  'MD5 与 SHA-1 只适合兼容性或普通文件一致性检查，不适合密码保护、签名或安全校验。':'Use MD5 and SHA-1 only for compatibility or ordinary file comparisons, not passwords, signatures or security checks.',
  '本次操作':'Session activity', '尚未执行任何操作':'No operations yet',
  '输出大小写':'Output case', '小写':'Lowercase', '大写':'Uppercase', '摘要长度':'Digest length',
  '完整 32 位':'Full 32 characters', '中间 16 位':'Middle 16 characters',
  '输入文本':'Input text', '输入内容后实时计算':'Enter text to calculate', '摘要结果':'Digest results',
  '等待输入':'Waiting for input', '立即计算':'Calculate', '清空敏感内容':'Clear sensitive data',
  '清空':'Clear', '执行':'Run', '模式':'Mode', '填充':'Padding', '文本':'Text', '文件':'File',
  '密钥 · ':'Key · ', '密钥':'Key', '字节':'bytes', '任意非空':'Any nonempty value',
  'Hex 或文本，严格校验长度':'Hex or text; exact byte length required', '安全随机生成':'Generate securely',
  '输入':'Input', '输出':'Output', '加密':'Encrypt', '解密':'Decrypt',
  '选择需要加密或解密的文件':'Choose a file to encrypt or decrypt',
  '使用 Argon2id + AES-256-GCM 分块认证容器':'Argon2id + AES-256-GCM authenticated chunks',
  '加密为 .tkaes':'Encrypt to .tkaes', '解密容器':'Decrypt container', '文件密码':'File password',
  '再次输入密码':'Confirm password', '等待开始':'Ready to start', '取消':'Cancel', '开始文件处理':'Process file',
  '方案':'Scheme', '兼容':'Legacy', '标准':'Standard', '密钥位数':'Key size', '密文顺序':'Ciphertext order',
  '生成密钥对':'Generate key pair', '公钥':'Public key', '私钥 · 不会保存':'Private key · session only',
  '不会保存':'Not saved', '选择文件':'Choose a file', '流式读取，不会一次载入内存':'Streams the file without loading it all into memory',
  'HMAC 密钥':'HMAC key', '开始计算':'Calculate', '算法':'Algorithm',
  '输入内容超过 2 MB 限制':'Input exceeds the 2 MB limit',
  'Hex 格式无效，请使用成对的十六进制字符':'Invalid Hex; use pairs of hexadecimal characters',
  'Base64 格式无效':'Invalid Base64',
  '解密结果不是有效的 UTF-8 文本，请检查密钥、IV 和输出格式':'The decrypted data is not UTF-8. Check the key, IV and output encoding.',
  '请输入密钥':'Enter a key', '当前算法不支持所选模式':'This algorithm does not support the selected mode',
  '当前算法不支持所选填充方式':'This algorithm does not support the selected padding',
  '当前加密操作无效':'Invalid crypto operation', '当前 RSA 加密方案无效':'Invalid RSA scheme',
  '输入长度必须是分组大小的整数倍':'Input length must be a multiple of the block size',
  'RSA 密钥必须使用标准 PEM 格式':'RSA keys must use standard PEM encoding',
  '不支持所选 RSA 密钥位数':'Unsupported RSA key size', 'RSA 公钥格式无效':'Invalid RSA public key',
  'RSA 私钥格式无效':'Invalid RSA private key', 'RSA 密文不是有效的 Base64':'RSA ciphertext must be valid Base64',
  'RSA 加密失败，请检查明文长度和公钥':'RSA encryption failed. Check the plaintext length and public key.',
  'RSA 解密失败，请检查密文、私钥和加密方案':'RSA decryption failed. Check the ciphertext, private key and scheme.',
  'RSA 解密结果不是有效的 UTF-8 文本':'The RSA result is not valid UTF-8 text',
  'PKCS#1 v1.5 兼容模式仅支持 Windows 桌面版':'PKCS#1 v1.5 compatibility requires the Windows desktop app',
  'Windows 密码服务当前不可用':'Windows cryptography services are unavailable',
  '请至少选择一种摘要算法':'Select at least one hash algorithm', '包含不支持的文件摘要算法':'Unsupported file hash algorithm',
  '请输入 HMAC-SHA256 密钥':'Enter an HMAC-SHA256 key', '所选文件无效或已不存在':'The selected file is invalid or unavailable',
  '读取文件失败':'Could not read the file', '请输入文件密码':'Enter the file password',
  '所选文件不是有效的 ToolKnit 加密容器':'This file is not a valid ToolKnit encrypted container',
  '该加密容器版本暂不受支持':'Unsupported encrypted container version', '密码错误或文件已经损坏':'Incorrect password or damaged file',
  '加密容器末尾存在异常数据':'Unexpected data at the end of the container',
  '加密容器的密钥派生参数无效':'Invalid container key derivation parameters',
  'RSA-OAEP / SHA-256 不支持 512 位密钥，请选择至少 1024 位':'RSA-OAEP / SHA-256 requires at least a 1024-bit key',
  '操作已取消':'Cancelled', '未知错误':'Unknown error', '操作失败：':'Operation failed: ',
  '需要检查参数':'Check the parameters', '请先选择文件。':'Choose a file first.', '两次密码不一致':'Passwords do not match',
  '文件处理完成：':'File processed: ', '已复制结果':'Result copied', '复制失败，请重试':'Could not copy. Try again.'
};
const replacements = Object.entries(EN).sort((a,b) => b[0].length-a[0].length);
const pattern = new RegExp(replacements.map(([key]) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
export function cryptoCopy(value, lang) {
  return lang === 'en' ? String(value).replace(pattern, key => EN[key]) : String(value);
}
export function cryptoMessage(value, lang) {
  return lang === 'en' ? EN[String(value)] || String(value) : String(value);
}

/** Translate UI nodes in place so locale changes never recreate secret fields or workers. */
export function createCryptoLocalizer(root, getLanguage) {
  const originals = new WeakMap();
  function translated(node, key, value) {
    const previous = originals.get(node) || {};
    const source = previous[key]?.rendered === value ? previous[key].source : value;
    const rendered = cryptoCopy(source, getLanguage());
    previous[key] = { source, rendered }; originals.set(node, previous);
    return rendered;
  }
  return () => {
    const walker = root.ownerDocument.createTreeWalker(root, 4);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest('input,textarea,[data-file-name][data-user-file]')) continue;
      node.nodeValue = translated(node, 'text', node.nodeValue);
    }
    root.querySelectorAll('[placeholder],[title],[aria-label]').forEach(element => {
      for (const key of ['placeholder','title','aria-label']) {
        if (element.hasAttribute(key)) element.setAttribute(key, translated(element,key,element.getAttribute(key)));
      }
    });
  };
}

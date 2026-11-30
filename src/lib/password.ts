export function sha256(ascii: string): string {
  const mathPow = Math.pow;
  const lengthProperty = 'length';
  let i, j;
  let result = '';

  const words: number[] = [];
  const asciiLength = ascii[lengthProperty];
  const hash = [] as number[];
  const k = [] as number[];
  let primeCounter = 0;

  const isPrime = (n: number) => {
    for (let factor = 2; factor * factor <= n; factor++) {
      if (n % factor === 0) return false;
    }
    return true;
  };

  const getFractionalBits = (n: number) => {
    return ((n - Math.floor(n)) * 0x100000000) | 0;
  };

  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (isPrime(candidate)) {
      if (primeCounter < 8) {
        hash[primeCounter] = getFractionalBits(mathPow(candidate, 1 / 2));
      }
      k[primeCounter] = getFractionalBits(mathPow(candidate, 1 / 3));
      primeCounter++;
    }
  }

  const asciiBytes: number[] = [];
  for (i = 0; i < ascii[lengthProperty]; i++) {
    asciiBytes[i] = ascii.charCodeAt(i);
  }
  asciiBytes.push(0x80);

  while (asciiBytes[lengthProperty] % 64 !== 56) {
    asciiBytes.push(0);
  }

  const totalBits = asciiLength * 8;
  const bitsHex = totalBits.toString(16).padStart(16, '0');
  for (i = 0; i < 8; i++) {
    asciiBytes.push(parseInt(bitsHex.slice(i * 2, i * 2 + 2), 16));
  }

  for (i = 0; i < asciiBytes[lengthProperty]; i += 4) {
    words.push(
      (asciiBytes[i] << 24) |
      (asciiBytes[i + 1] << 16) |
      (asciiBytes[i + 2] << 8) |
      asciiBytes[i + 3]
    );
  }

  for (i = 0; i < words[lengthProperty]; i += 16) {
    const w = new Array(64);
    for (j = 0; j < 16; j++) {
      w[j] = words[i + j];
    }
    for (j = 16; j < 64; j++) {
      const s0 =
        (rightRotate(w[j - 15], 7) ^
          rightRotate(w[j - 15], 18) ^
          (w[j - 15] >>> 3)) >>> 0;
      const s1 =
        (rightRotate(w[j - 2], 17) ^
          rightRotate(w[j - 2], 19) ^
          (w[j - 2] >>> 10)) >>> 0;
      w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
    }

    let a = hash[0];
    let b = hash[1];
    let c = hash[2];
    let d = hash[3];
    let e = hash[4];
    let f = hash[5];
    let g = hash[6];
    let h = hash[7];

    for (j = 0; j < 64; j++) {
      const S1 =
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) >>> 0;
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + k[j] + w[j]) | 0;
      const S0 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) >>> 0;
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    hash[0] = (hash[0] + a) | 0;
    hash[1] = (hash[1] + b) | 0;
    hash[2] = (hash[2] + c) | 0;
    hash[3] = (hash[3] + d) | 0;
    hash[4] = (hash[4] + e) | 0;
    hash[5] = (hash[5] + f) | 0;
    hash[6] = (hash[6] + g) | 0;
    hash[7] = (hash[7] + h) | 0;
  }

  for (i = 0; i < 8; i++) {
    const hex = (hash[i] >>> 0).toString(16).padStart(8, '0');
    result += hex;
  }

  return result;

  function rightRotate(value: number, amount: number) {
    return (value >>> amount) | (value << (32 - amount));
  }
}

export function hashPassword(password: string): string {
  const salt = Math.random().toString(36).substring(2, 10);
  const hash = sha256(password + salt);
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, storedValue: string): boolean {
  if (!storedValue) return false;
  
  if (!storedValue.includes(':')) {
    return password === storedValue;
  }
  
  const [salt, hash] = storedValue.split(':');
  const computedHash = sha256(password + salt);
  return computedHash === hash;
}

export function normalizeHostForPassword(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith('www.')) {
    host = host.slice(4);
  }
  return host;
}

export function isTargetHostUnlocked(unlockedHost: string, currentHost: string): boolean {
  return normalizeHostForPassword(unlockedHost) === normalizeHostForPassword(currentHost);
}

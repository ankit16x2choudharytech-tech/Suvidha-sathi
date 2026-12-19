import { argon2id, setWASMModules } from "argon2-wasm-edge";
import argon2WASM from "argon2-wasm-edge/wasm/argon2.wasm";
import blake2bWASM from "argon2-wasm-edge/wasm/blake2b.wasm";

const ARGON2_PARAMETERS = {
  iterations: 2,
  parallelism: 1,
  memorySize: 19_456,
  hashLength: 32,
  outputType: "encoded" as const,
};

// The modules are compiled by Cloudflare's Worker module loader, not by
// WebAssembly.compile at request time. setWASMModules only seeds the library
// cache with those already-compiled modules.
const wasmReady = import.meta.env.DEV
  ? Promise.resolve()
  : setWASMModules({ argon2WASM, blake2bWASM });

function decodePhcBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+$/.test(value)) throw new Error("Invalid Argon2 hash encoding.");
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 12 || password.length > 256) {
    throw new Error("Password must contain between 12 and 256 characters.");
  }
  await wasmReady;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return argon2id({ ...ARGON2_PARAMETERS, password, salt });
}

export async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  if (password.length === 0 || password.length > 256 || encodedHash.length > 256) return false;
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(encodedHash);
  if (!match) return false;

  // Only accept the parameters this application currently issues. This also
  // prevents a corrupted database hash from requesting excessive Worker CPU/RAM.
  if (Number(match[1]) !== ARGON2_PARAMETERS.memorySize || Number(match[2]) !== ARGON2_PARAMETERS.iterations || Number(match[3]) !== ARGON2_PARAMETERS.parallelism) {
    return false;
  }

  let salt: Uint8Array;
  let expected: Uint8Array;
  try {
    salt = decodePhcBase64(match[4]!);
    expected = decodePhcBase64(match[5]!);
  } catch {
    return false;
  }
  if (salt.length !== 16 || expected.length !== ARGON2_PARAMETERS.hashLength) return false;

  try {
    await wasmReady;
    const actual = await argon2id({ ...ARGON2_PARAMETERS, password, salt, outputType: "binary" });
    return constantTimeEqual(actual, expected);
  } catch {
    return false;
  }
}

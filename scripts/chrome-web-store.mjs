import { createHash } from 'node:crypto';
import { expect } from '@playwright/test';

// Preserve the actual store identity when loading the signed package unpacked.
// CRX3 contains protobuf signing proofs; select the public key for this store ID.
function protobufFields(bytes) {
  let offset = 0;
  const fields = [];
  const number = () => {
    let value = 0, shift = 0, byte;
    do { byte = bytes[offset++]; value += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128);
    return value;
  };
  while (offset < bytes.length) {
    const tag = number();
    if ((tag & 7) === 0) number();
    else if ((tag & 7) === 2) { const size = number(); fields.push([tag >> 3, bytes.subarray(offset, offset + size)]); offset += size; }
    else throw new Error('Unexpected CRX3 protobuf wire type.');
  }
  return fields;
}
export function chromeStoreKey(crx, store_id) {
  expect(crx.toString('ascii', 0, 4)).toBe('Cr24');
  expect(crx.readUInt32LE(4)).toBe(3);
  const public_keys = protobufFields(crx.subarray(12, 12 + crx.readUInt32LE(8)))
    .filter(([field]) => field === 2 || field === 3).flatMap(([, proof]) => protobufFields(proof))
    .filter(([field]) => field === 1).map(([, key]) => key);
  const store_key = public_keys.find((key) => createHash('sha256').update(key).digest('hex').slice(0, 32)
    .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + parseInt(digit, 16))) === store_id);
  if (!store_key) throw new Error('Published CRX does not contain the expected store signing key.');
  return store_key.toString('base64');
}

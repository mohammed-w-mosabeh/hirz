import { createECDH } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { aes128gcm, encryptPayload } from '../src/notify/webpush.ts';

/**
 * Web Push payload encryption against the published test vectors, so a mistake shared by the
 * implementation and a hand-written decryptor in a test can't hide. Values are copied verbatim
 * from the RFC text (whitespace removed).
 */

const b = (s: string) => Buffer.from(s.replace(/\s+/g, ''), 'base64url');

describe('RFC 8188 §3.1 (aes128gcm, one record, empty keyid)', () => {
  it('reproduces the example body byte for byte', () => {
    const body = aes128gcm(
      b('yqdlZ-tYemfogSmv7Ws5PQ'),
      b('I1BsxtFttlv3u_Oo94xnmw'),
      Buffer.alloc(0),
      Buffer.from('I am the walrus'),
    );
    expect(body.toString('base64url')).toBe(
      b('I1BsxtFttlv3u_Oo94xnmwAAEAAA-NAVub2qFgBEuQKRapoZu-IxkIva3MEB1PD-ly8Thjg').toString('base64url'),
    );
    // The prose says 54 octets; the example's own base64url decodes to 53 (21 + 15 + 1 + 16).
    expect(body.length).toBe(53);
  });
});

describe('RFC 8291 §5 / Appendix A (Web Push message encryption)', () => {
  const plaintext = 'When I grow up, I want to be a watermelon';
  const asPrivate = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
  const asPublic = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const uaPublic = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
  const salt = 'DGv6ra1nlYgDCS1FRnbzlw';
  const authSecret = 'BTBZMqHH6r4Tts7J_aSIgg';
  const expected = `DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
    mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
    pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`;

  it('reproduces the push message body byte for byte', () => {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(b(asPrivate));
    expect(ecdh.getPublicKey().toString('base64url')).toBe(asPublic);
    const body = encryptPayload(
      Buffer.from(plaintext),
      { p256dh: uaPublic, auth: authSecret },
      { ecdh, salt: b(salt) },
    );
    // §5 says Content-Length 145; the body shown decodes to 144 (86 header + 41 + 1 + 16).
    expect(body.length).toBe(144);
    expect(body.toString('base64url')).toBe(b(expected).toString('base64url'));
  });

  it('has the 86-octet header from Appendix A', () => {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(b(asPrivate));
    const body = encryptPayload(
      Buffer.from(plaintext),
      { p256dh: uaPublic, auth: authSecret },
      { ecdh, salt: b(salt) },
    );
    expect(body.subarray(0, 86).toString('base64url')).toBe(
      b(`DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z 9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
         mlMoZIIgDll6e3vCYLocInmYWAmS6Tlz AC8wEqKK6PBru3jl7A8`).toString('base64url'),
    );
  });
});

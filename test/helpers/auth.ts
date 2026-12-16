type AuthHeaders = { Authorization: string; "Idempotency-Key"?: string };

import { importJWK, SignJWT } from "jose";

// Synthetic loopback fixture only.
export const privateJwk = {
  kty: "RSA",
  n: "r1MQuBi1keNi9nBcwKtW8HOwK-CQtEDATw3bVj2JV42xBISgPvIUjIFQHfgBleW6YlauWEeBpReMxcw-ni0aCX2hGQHkyxCtHXM_hZn31jCBqfKj2-E29AK6ab1BpXqHkbs2uO8E0LdQdFCKVoDFSpCMrs_L7K0INi1ZeZbHzMibLlbQUv9jImAe_sXJ84BNMi66PrfeLe-yKMv5JuKJ5Z6t8Uv1ZzedMuPzyJ3jslezRrRiu8nJIBFs-i-ZDoTMgsqRH1Y0F9em0PJnANchuzh6iYT-IaxAfMtnCFNJHg0fBJmT5NCISlUoStnGqfkP3vJcG02hIkT6Cl1TjrvtlQ",
  e: "AQAB",
  d: "E_aHF5M2r3Ee_lUOdqC70j61_1T_XQrnasj24dO5bPb1AkDwtyIc3V_HBdaMpasGBTb9_I7N0ATFsmr-cUfM6Go92ulYihewwoLyJ23_5otY5Ec8yadT-MZLwAj87dDtGVaiFT4gA_zvhAL8sXtRm5sobao6-8y6--I_hyT4RJSdt1CY7E-AbyxU46tk-Abp7Kvxa2zCtexzDTeJxdoQLX8wE5ltjXrC1_HeZMsyDWr4b2mr250kwobLlkpxayPpHTIv2EIpF1GwQM1qutz86gmqTsPur4NEj6xeDJXf32mPdAWhHuUWremaZr-ftwJGHaIbFF8Pwf4tqJOdkUHYcQ",
  p: "2DER4-n7V2jMA7JGUYETPf2Ik1q_nHzMLflI2gRqp7I0-z-Kxhka9q84VpxdDKaw5ayjNFkrmztQZOX3MW1f80ZWdKGeq9fLG03b49wdI_Z9hp-Yhcyr-u801YxxxIW8d2KtfI2JA_SQFhTbBflN4LhpSCtPkodHv3o7evmMt3E",
  q: "z5uUqN1myYi3uQMXKrq63fk-gHNsNv_SmRBMmeTVqHY2FzffsdwcYc87C1l_9bPey6rj-3lR4ONNflz3FmpsUzLsXp4nL7Cfhs3KwUMUcltHi0qZL3E19UMLLORJCaqt_SnDOlLa8_muy7eYAejsHwV09WxN0Ggh-VAVArk1bmU",
  dp: "G9M8_TuZSOfJElS4rjbRtjHSiTyt2sNJOEWUddMJsynBnfDQuKx0hvmIY8VeSImPzQ_KNaugbCtXLpVWmnr8VYBhEkPW-0Eb-BiuS4aCDaXlBBW4eMgd_n8ZKr8XyXZ5ClieAaDp2KN6hA0NH5i1yE2T52EDrdVRi7h8vVgvH1E",
  dq: "x7Xed-MjsdM3CV8TtiMTB91wZpiiDPZjXKL1TUV40ymENymkorAfDWgQYIakNXPmav3lek_ml_OQ5HIBryqJMi_Wed6hy5qYm1D0Lp2c2bU9SZ1lZuH9CgaIhZLFP-tUnCjEiSKTRgd2QrpGG_A41E6niD-7SzQhGngS_h-0apE",
  qi: "YX88Db7Rf7rVUay_hmjtwxQLp_8yMhUHrWDS_0GskN_Zz3Sj9Fx3MBBeKjdAQWVy3AqD7O-cmtsskSbQ37eDczRnZZDg44EXt5ifSdUnGVNEeS3qpwhhlT3urQbuDx7-45tFlNq1yG3wNGTSTuAq7lXfBqr3HHwv7itnew_Ahfk",
  kid: "test-key",
  alg: "RS256",
};

export interface TokenOverrides {
  issuer?: string;
  expiresAt?: number;
  auctionId?: string;
}

export async function tokenFor(
  subject: string,
  role: "seller" | "bidder" | "viewer",
  overrides?: TokenOverrides,
): Promise<string> {
  const key = await importJWK(privateJwk, "RS256");

  const token = new SignJWT({ sid: "sid-" + subject, role, auctionId: overrides?.auctionId })
    .setProtectedHeader({ alg: "RS256", kid: privateJwk.kid })
    .setSubject(subject)
    .setIssuer(overrides?.issuer ?? "https://auction.test")
    .setAudience("live-auction-test")
    .setIssuedAt();

  if (overrides?.expiresAt !== undefined) {
    token.setExpirationTime(overrides.expiresAt);
  } else {
    token.setExpirationTime("15m");
  }

  return token.sign(key);
}

export async function actorHeaders(
  subject: string,
  role: "seller" | "bidder" | "viewer",
  idempotencyKey?: string,
): Promise<Record<string, string>> {
  const headers: AuthHeaders = {
    Authorization: `Bearer ${await tokenFor(subject, role)}`,
  };

  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }

  return headers;
}

export async function websocketProtocols(
  subject: string,
  role: "seller" | "bidder" | "viewer",
): Promise<string> {
  return `auction.v1, auth.${await tokenFor(subject, role)}`;
}

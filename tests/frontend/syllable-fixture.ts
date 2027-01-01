export const syllableFixture = {
  format: 1,
  language: "en",
  version: "fixture",
  speech: { engine: "compromise-speech", version: "0.2.0" },
  rules: {
    single_sound: { source: "^(?:wh*o+a+h*|brr|hmm|skrrt|ooh)$", flags: "i" },
    consonant_initials: { source: "^[B-DF-HJ-NP-TV-XZ]{2,6}$", flags: "" },
    not_initials: { source: "^(?:SH+|HM+|MM+|PS+T|ZZ+)$", flags: "" },
    initials_max_letters: 8,
    fallbacks: [
      { suffix: "ings", replace: "ing" },
      { suffix: "in", replace: "ing" },
    ],
    ing_suffix: { source: "^in(?:gs?|['’])\\p{P}*$", flags: "iu" },
    min_piece_ms: 120,
    min_split_ms: 240,
    hyphen_bonus: 2,
  },
  dictionary: { everybody: [3, 2, 2], whatever: [4, 1], beautiful: [4, 2], here: 0, tv: 1, mp: 1 },
};

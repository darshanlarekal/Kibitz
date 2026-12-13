import path from "node:path";

// LeelaChessZero/lc0 v0.32.1 and CSSLab/maia3 (PEP 610 direct_url.json).
export const lc0Revision = "fd71a2d921b689c5f479d3227c3806c8e272d9c5";
export const maia3Revision = "1e13597c42d4858b7cfd7cfdae01e297263364b2";

// Arch extra/x86_64 package database and the library extracted from that archive.
export const openblas = {
  filename: "openblas-0.3.34-1-x86_64.pkg.tar.zst",
  sha256: "854099273915eadb8d5e94e88104c4a14fe26a275ecd71d4590cdbc8545765a3",
  library: "b816e536dd0dbf28b00052d2af6e731a15cc83d52042d2c5277cc77bd1db3bf6",
};

// SHA-256 of the compressed v1.0 weights, cross-checked against maia_weights at this revision.
export const weightsRevision = "749204cf5979ce7f8b0412e804a4ee7c83c49ff8";
export const networks = {
  "maia-1100": "e1cf1cd0c96b8a4fa6a275f4b9fd54ed1ffebf9fe44641b9fceded310e9619c4",
  "maia-1200": "ead4ba953f233ae732999ebc1e2b675378148527ebcfad2f0acbc5e4c224d98e",
  "maia-1300": "36195f87bf4761834baa0bf87472b18509a7261a9d7d6f1a8443261369a733f2",
  "maia-1400": "d5353ea6766356dad2d28920c6692f37a5f30963767f1a3105d33b4d0af011e8",
  "maia-1500": "35ab6f20421d59e1df3b17c5a5016947af4c6761368ef84044a9a9c7619a9a00",
  "maia-1600": "d2c9e5948581acf4b9fc0b1e720c5dc0fe64ce80cfc4a239d3f8a42e1176c876",
  "maia-1700": "d277eacd792d340a30abb464dc65127254e65cac57abca17facc469889b96478",
  "maia-1800": "0031ad7c4256b1fd09fbebd28418d644d68b26cd2a45df4967ccf5c7ec9c4965",
  "maia-1900": "e2f565f42d7cd9f122557e6dc4eb84e5bbaedceda1d404dc485d3611c7c97a12",
};

// UofTCSSLab model revisions and the corresponding Hugging Face LFS SHA-256 values.
export const checkpoints = {
  "maia3-5m": {
    repo: "UofTCSSLab/Maia3-5M",
    revision: "b6559de2398d7140b985f28fd2c19fb5e47ddabe",
    sha256: "ba14208b2992d85502f5fb501934abf6aaaeb355e9f3fdf90e326911f562524f",
  },
  "maia3-23m": {
    repo: "UofTCSSLab/Maia3-23M",
    revision: "51a0145a8178046f7de23119160b136672deeb2b",
    sha256: "bce6cd1af5f0399ac7eed33fabb7a6a2ef6193662c2740f262bf93af7bfb3569",
  },
  "maia3-79m": {
    repo: "UofTCSSLab/Maia3-79M",
    revision: "a107d6ceb7b298cb04ae1da4edffe2939858b894",
    sha256: "3fc6181d5db789b45a15305732148757ae74efa3e0028e81ba335b462dac45c2",
  },
};

export function checkpointPath(home, model) {
  const { repo, revision } = checkpoints[model];
  return path.join(home, "hub", `models--${repo.replace("/", "--")}`, "snapshots", revision, `${model}.pt`);
}

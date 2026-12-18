`TestUSD.sol` is a minimal ERC-20 with EIP-712 and EIP-3009 `transferWithAuthorization`,
used only by `../anvil.test.ts` to exercise the real viem chain client against a local
EVM. It is a test fixture, not the real USDG.

`TestUSD.json` holds its ABI and bytecode, compiled with solc-js 0.8 (evmVersion `paris`):

```js
// npm i solc@0.8   then   node compile.cjs
const solc = require("solc"), fs = require("fs");
const out = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: { "TestUSD.sol": { content: fs.readFileSync("TestUSD.sol", "utf8") } },
  settings: { evmVersion: "paris", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
})));
const c = out.contracts["TestUSD.sol"].TestUSD;
fs.writeFileSync("TestUSD.json", JSON.stringify({ abi: c.abi, bytecode: "0x" + c.evm.bytecode.object }));
```

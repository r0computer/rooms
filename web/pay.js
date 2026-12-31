// Paying a worker from the wallet this page runs in (a wallet's own browser, or an extension), and naming a payment made elsewhere.
// The person signs every transfer in the wallet; this file never signs anything. Every message says what happened and what to do next.
const WAIT_MS = 120_000;
const CHAINS = {
  84532: { name: 'Base Sepolia', unit: 'test USDC', add: { chainId: '0x14a34', chainName: 'Base Sepolia', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://sepolia.base.org'], blockExplorerUrls: ['https://sepolia.basescan.org'] } },
  8453: { name: 'Base', unit: 'USDC', add: { chainId: '0x2105', chainName: 'Base', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://mainnet.base.org'], blockExplorerUrls: ['https://basescan.org'] } },
};
const KNOWN = { 1: 'Ethereum', 10: 'OP Mainnet', 137: 'Polygon', 8453: 'Base', 84532: 'Base Sepolia', 42161: 'Arbitrum', 11155111: 'Sepolia' };
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
const pad = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const usdc = (micro) => { const v = BigInt(micro); return `${v / 1_000_000n}.${String(v % 1_000_000n).padStart(6, '0')}`.replace(/\.?0+$/, ''); };

/** transfer(to, amount) of an ERC-20, as call data */
export const transferData = (to, micro) => '0xa9059cbb' + pad(to) + pad(BigInt(micro).toString(16));

class Said extends Error {}
function askRaw(eth, method, params, ms) {
  let t;
  return Promise.race([
    eth.request(params ? { method, params } : { method }).finally(() => clearTimeout(t)),
    new Promise((_, no) => { t = setTimeout(() => no(Object.assign(new Error('timeout'), { code: 'timeout' })), ms); }),
  ]);
}
const refused = (e) => e?.code === 4001 || e?.code === 'ACTION_REJECTED' || /user (rejected|denied)|rejected the request/i.test(e?.message ?? '');
const timedOut = (e) => e?.code === 'timeout';

/**
 * The block for the pay sheet: "Pay from this wallet" when the page has a wallet, and always "Paid from somewhere else?".
 * o: { h, eth, chainId, token, payTo, dueMicro, tell(tx) -> Promise<{ ok, why, wait }>, done(), sent?: { tx, at } (a transfer this device
 *   sent earlier), keep?(tx | null) (remember or forget it), waitMs?, pollMs? (tests) }
 */
export function payBlock(o) {
  const { h } = o, net = CHAINS[o.chainId] ?? { name: `chain ${o.chainId}`, unit: 'USDC' };
  const W = o.waitMs ?? WAIT_MS, ask = (eth, m, p, ms = W) => askRaw(eth, m, p, ms);
  const status = h('p.wpaystate', { role: 'status', ariaLive: 'polite' });
  const say = (s) => { status.textContent = s; };
  let busy = false, stop = false;

  // a definite no for a remembered transfer: forget it and offer the wallet again
  const drop = () => { o.keep?.(null); btn.hidden = false; };
  // after a hash is known: tell the house until it has seen it 10 blocks deep
  async function follow(tx, lead = `Sent (${short(tx)})`) {
    o.keep?.(tx);
    for (let i = 0, absent = 0; i < 60 && !stop && document.contains(status); i++) {
      let r; try { r = await o.tell(tx); } catch (e) { r = { ok: false, why: e.message, wait: true }; }
      if (r.wait && /not on the chain/.test(r.why) && ++absent > 12) { drop(); say(`${net.name} does not know ${short(tx)} after two minutes. A transfer on another network does not pay this job. Check the network in the wallet's activity, and paste the hash again once it shows there as done.`); return false; }
      if (r.ok) { say('The house saw the payment on ' + net.name + '. Opening the work…'); o.done(); return true; }
      if (!r.wait) { drop(); say(`The house did not take this transaction: ${r.why} Nothing more was paid. If you think it is right, check it on the explorer and paste the hash again.`); return false; }
      say(`${lead}. Waiting for ${net.name}: ${r.why} This takes about half a minute; you can keep this open.`);
      await new Promise((ok) => setTimeout(ok, o.pollMs ?? 10_000));
    }
    if (!stop && document.contains(status)) say(`The house has not seen ${short(tx)} yet. It keeps looking by itself; open Your orders again later.`);
    return false;
  }

  async function pay() {
    if (busy) return; busy = true; btn.disabled = true;
    const eth = o.eth, again = 'Tap Pay from this wallet to try again.', then = 'tap Pay from this wallet again.';
    try {
      say('Asking the wallet for your address…');
      let acc;
      try { acc = await ask(eth, 'eth_requestAccounts'); } catch (e) {
        if (refused(e)) throw new Said(`You did not let this page see your wallet. Nothing was paid. ${again}`);
        if (timedOut(e)) throw new Said(`The wallet did not answer within two minutes. Open the wallet, unlock it if it asks, then ${then}`);
        throw e;
      }
      if (!acc?.length) throw new Said(`The wallet gave no address; it may be locked. Open it, unlock it, then ${then}`);

      say(`Checking that the wallet is on ${net.name}…`);
      let cid = Number(await ask(eth, 'eth_chainId'));
      if (cid !== o.chainId) {
        const on = KNOWN[cid] ?? `chain ${cid}`;
        say(`The wallet is on ${on}. Asking it to switch to ${net.name}…`);
        try { await ask(eth, 'wallet_switchEthereumChain', [{ chainId: '0x' + o.chainId.toString(16) }]); } catch (e) {
          if (e?.code === 4902 && net.add) {
            try { await ask(eth, 'wallet_addEthereumChain', [net.add]); } catch (e2) { if (!refused(e2) && !timedOut(e2)) throw e2; }
          } else if (!refused(e) && !timedOut(e) && e?.code !== 4200 && e?.code !== -32601) throw e;
        }
        cid = Number(await ask(eth, 'eth_chainId'));
        if (cid !== o.chainId) throw new Said(`The wallet is on ${on}, and this job is paid on ${net.name}. Nothing was paid. Switch the wallet to ${net.name}, then ${then}`);
      }

      // read the address again just before sending: the person may have changed account in the wallet meanwhile
      const now = (await ask(eth, 'eth_accounts').catch(() => acc)) ?? acc, from = String(now[0] ?? acc[0]).toLowerCase();
      if (from === o.payTo.toLowerCase()) throw new Said(`This wallet (${short(from)}) is the worker's own address. Nothing was paid. Pay from another wallet.`);
      const bal = await ask(eth, 'eth_call', [{ to: o.token, data: '0x70a08231' + pad(from) }, 'latest']).then((v) => BigInt(v && v !== '0x' ? v : 0), () => null);
      if (bal !== null && bal < BigInt(o.dueMicro)) throw new Said(`This wallet (${short(from)}) has ${usdc(bal)} ${net.unit} on ${net.name}; the job needs ${usdc(o.dueMicro)}. Nothing was paid. ${o.chainId === 84532 ? 'Get test USDC for Base Sepolia from a faucet, or pay from another wallet with the QR code.' : 'Add USDC on Base to this wallet, or pay from another wallet with the QR code.'}`);

      say(`Confirm in the wallet: ${usdc(o.dueMicro)} ${net.unit} to ${short(o.payTo)}.`);
      let tx;
      try { tx = await ask(eth, 'eth_sendTransaction', [{ from, to: o.token, data: transferData(o.payTo, o.dueMicro), value: '0x0' }], W * 2.5); } catch (e) {
        if (refused(e)) throw new Said(`You said no in the wallet. Nothing was paid. ${again}`);
        if (timedOut(e)) throw new Said('The wallet did not answer within five minutes. Look at the wallet\'s activity before you tap again: if the transfer was sent, paste its transaction hash below instead, so you do not pay twice.');
        throw e;
      }
      if (typeof tx !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(tx)) throw new Said('The wallet answered without a transaction hash. Look at the wallet\'s activity: if the transfer was sent, paste its hash below.');
      busy = false; btn.hidden = true;
      await follow(tx.toLowerCase());
    } catch (e) {
      say(e instanceof Said ? e.message : `The wallet said: ${String(e?.message ?? e).slice(0, 160)}. Nothing was paid unless the wallet shows a sent transfer. ${again}`);
    } finally { if (busy) { busy = false; btn.disabled = false; } }
  }

  const btn = h('button.btn.w', { type: 'button', onclick: pay }, 'Pay from this wallet');
  const hash = h('input.winput', { type: 'text', inputMode: 'text', autocapitalize: 'off', autocomplete: 'off', spellcheck: false, enterKeyHint: 'send', placeholder: '0x… transaction hash', ariaLabel: 'Transaction hash of your payment' });
  const name = async () => {
    const v = hash.value.trim().toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(v)) return say('A transaction hash is 0x and 64 letters and digits. Copy it from the wallet\'s activity or the explorer.');
    nameBtn.disabled = true; say('Asking the house to look at this transaction…');
    await follow(v); nameBtn.disabled = false;
  };
  hash.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); name(); } });
  const nameBtn = h('button.btn.k', { type: 'button', onclick: name }, 'Tell the house');
  const block = h('div.wwallet', {},
    o.eth ? btn : null,
    status,
    h('details.wpaid', {}, h('summary', {}, 'Paid from somewhere else, or another amount?'),
      h('p.dim.small', {}, `Paste the transaction hash. The house checks that it sent at least ${usdc(o.dueMicro)} ${net.unit} on ${net.name} to the worker, after the work was judged.`),
      h('div.row.wrow', {}, hash, nameBtn)));
  block.stop = () => { stop = true; };
  // a transfer this device already sent (the tab was closed or reloaded meanwhile): follow it, and do not offer to pay twice
  if (o.sent?.tx && /^0x[0-9a-f]{64}$/.test(o.sent.tx)) {
    btn.hidden = true;
    const min = Math.max(0, Math.round((Date.now() - (o.sent.at ?? Date.now())) / 60_000));
    const lead = `This device sent ${short(o.sent.tx)} ${min < 1 ? 'a moment ago' : min === 1 ? 'a minute ago' : min < 120 ? `${min} minutes ago` : 'earlier'}`;
    say(`${lead}. Asking the house about it…`);
    queueMicrotask(() => follow(o.sent.tx, lead));
  }
  return block;
}

const storageKey = 'ladderlens.peers.v1';

export interface Peer {
  name: string;
  addresses: string[];
}

// Parse literals only. No DNS lookups or network requests.
function canonical(address: string): string {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address) &&
      address.split('.').every(part => Number(part) <= 255 && String(Number(part)) === part)) {
    return address;
  }
  if (address.includes(':') && /^[a-f\d:.]+$/i.test(address)) {
    try { return new URL('http://[' + address + ']').hostname.slice(1, -1); }
    catch { /* invalid IPv6 */ }
  }
  return '';
}

export function peerIndex(peers: Peer[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const { name, addresses } of peers) {
    if (!name.trim() || name.length > 32 || !addresses.length) {
      throw new Error('Enter a name (up to 32 characters) and at least one IP address per peer.');
    }
    for (const address of addresses) {
      const key = canonical(address);
      if (!key) throw new Error('Use individual IPv4 or IPv6 addresses without ports or prefixes.');
      if (index.has(key)) throw new Error('An IP address can only appear once.');
      index.set(key, name.trim());
    }
  }
  return index;
}

export class PeerSettings {
  private peers: Peer[] = [];
  private index = new Map<string, string>();
  private warning = '';

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      if (!Array.isArray(saved)) throw new Error();
      this.index = peerIndex(saved);
      this.peers = saved;
    } catch {
      this.warning = 'Could not read local peer settings. Check browser storage permissions.';
    }
  }

  lookup(address?: string): string | undefined {
    return address ? this.index.get(canonical(address)) : undefined;
  }

  open(onSave: () => void): void {
    const dialog = document.createElement('dialog');
    dialog.className = 'peer-settings';
    dialog.setAttribute('aria-labelledby', 'peerTitle');
    dialog.innerHTML = `
      <h2 id="peerTitle">SIP peers</h2>
      <p>Give each peer a name and enter its IP addresses separated by commas. Names appear beside the original addresses.</p>
      <div class="peer-rows"></div>
      <button class="btn add">+ Add peer</button>
      <p>Saved in this browser only. LadderLens never uploads these settings or adds your names to exports. Remove all rows and save to clear them.</p>
      <div role="alert"></div>
      <footer><button class="btn cancel">Cancel</button><button class="btn btn-primary save">Save locally</button></footer>`;
    const rows = dialog.querySelector<HTMLElement>('.peer-rows')!;
    const alert = dialog.querySelector<HTMLElement>('[role=alert]')!;
    alert.textContent = this.warning;

    function add(peer?: Peer) {
      const row = document.createElement('div');
      row.className = 'peer-row';
      row.innerHTML = `
        <label>Name<input maxlength="32" autocomplete="off" spellcheck="false" placeholder="Gamma"></label>
        <label>IP addresses<input autocomplete="off" spellcheck="false" placeholder="192.0.2.1, 192.0.2.2"></label>
        <button class="btn">Remove</button>`;
      const [name, addresses] = row.querySelectorAll('input');
      name.value = peer?.name ?? '';
      addresses.value = peer?.addresses.join(', ') ?? '';
      row.querySelector('button')!.onclick = () => row.remove();
      rows.append(row);
      if (!peer) name.focus();
    }

    this.peers.forEach(add);
    if (!this.peers.length) add();
    dialog.querySelector<HTMLButtonElement>('.add')!.onclick = () => add();
    dialog.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => dialog.close();
    dialog.querySelector<HTMLButtonElement>('.save')!.onclick = () => {
      const peers = Array.from(rows.children, row => {
        const [name, addresses] = row.querySelectorAll('input');
        return { name: name.value.trim(), addresses: addresses.value.split(/[,\s]+/).filter(Boolean) };
      });
      let index: Map<string, string>;
      try {
        index = peerIndex(peers);
      } catch (error) {
        alert.textContent = (error as Error).message;
        return;
      }
      try {
        if (peers.length) localStorage.setItem(storageKey, JSON.stringify(peers));
        else localStorage.removeItem(storageKey);
      } catch {
        alert.textContent = 'Could not save locally. Check browser storage permissions.';
        return;
      }
      this.peers = peers;
      this.index = index;
      this.warning = '';
      dialog.close();
      onSave();
    };
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  }
}

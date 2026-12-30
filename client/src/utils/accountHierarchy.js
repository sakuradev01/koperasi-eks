export function buildAccountHierarchy(accounts = []) {
  const nodes = accounts.map((account) => ({ account, children: [] }));
  const nodesByCode = new Map();

  for (const node of nodes) {
    const code = String(node.account.account_code || "").trim();
    if (code) nodesByCode.set(code, node);
  }

  const roots = [];
  for (const node of nodes) {
    const code = String(node.account.account_code || "").trim();
    const segments = code.split(".");
    let parent = null;

    for (let length = segments.length - 1; length > 0; length -= 1) {
      parent = nodesByCode.get(segments.slice(0, length).join(".")) || null;
      if (parent) break;
    }

    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }

  return roots;
}

export function getAccountHierarchyTotal(node, getAmount) {
  const ownAmount = Number(getAmount(node.account) || 0);
  return node.children.reduce(
    (total, child) => total + getAccountHierarchyTotal(child, getAmount),
    ownAmount,
  );
}

export function Markdown({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = (k: number) => {
    if (list.length) blocks.push(<ul key={`ul${k}`} className="my-2 list-disc space-y-1 pl-5">{list.map((li, i) => <li key={i}>{li}</li>)}</ul>);
    list = [];
  };
  text.split("\n").forEach((line, i) => {
    if (line.startsWith("- ")) return void list.push(line.slice(2));
    flush(i);
    if (line.startsWith("# ")) blocks.push(<h3 key={i} className="mb-1 text-[19px] font-semibold tracking-tight">{line.slice(2)}</h3>);
    else if (line.startsWith("## ")) blocks.push(<h4 key={i} className="mt-4 text-[13px] font-semibold text-muted">{line.slice(3)}</h4>);
    else if (line.trim()) blocks.push(<p key={i} className="my-1">{line}</p>);
  });
  flush(-1);
  return <div>{blocks}</div>;
}

export function offerHtml(md: string): string {
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
  let html = "";
  let inList = false;
  for (const line of md.split("\n")) {
    if (line.startsWith("- ")) {
      if (!inList) html += "<ul>";
      inList = true;
      html += `<li>${esc(line.slice(2))}</li>`;
      continue;
    }
    if (inList) html += "</ul>";
    inList = false;
    if (line.startsWith("# ")) html += `<h1>${esc(line.slice(2))}</h1>`;
    else if (line.startsWith("## ")) html += `<h2>${esc(line.slice(3))}</h2>`;
    else if (line.trim()) html += `<p>${esc(line)}</p>`;
  }
  if (inList) html += "</ul>";
  return `<!doctype html><html><head><title>Offer</title><style>body{font:15px/1.55 -apple-system,system-ui,sans-serif;max-width:640px;margin:56px auto;color:#161616}h1{font-size:28px;letter-spacing:-.02em;margin:0 0 4px}h2{font-size:13px;color:#6b6a66;margin:28px 0 6px}ul{padding-left:20px}</style></head><body>${html}<script>window.onload=()=>window.print()</script></body></html>`;
}

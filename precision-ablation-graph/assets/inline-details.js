(() => {
  const data = JSON.parse(document.getElementById('inline-node-data').textContent);
  const chip = document.getElementById('focus-chip');
  const active = document.getElementById('focus-id');
  const heading = document.getElementById('focus-label');
  const section = document.createElement('section');
  section.id = 'inline-node-details';
  section.setAttribute('aria-label', '当前节点的说明与实验数据');
  section.hidden = true;
  const relations = document.getElementById('relationship-lens-list');
  chip.insertBefore(section,relations);

  function element(tag, text) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    return item;
  }

  function plain(value) {
    return String(value ?? '').replace(/\[\]\(source:[^)]+\)/g, '').replace(/\*\*|`/g, '');
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const input = element('textarea');
      input.style.position = 'fixed';
      input.style.opacity = '0';
      input.value = text;
      document.body.append(input);
      input.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } finally { input.remove(); }
      return copied;
    }
  }

  function button(label, value, status) {
    const control = element('button',label);
    control.type = 'button';
    control.addEventListener('click',async () => {
      const done = await copy(value());
      status.textContent = done ? '已复制' : '可选中文字后复制';
      control.focus();
    });
    return control;
  }

  function table(block) {
    const wrapper = element('div');
    wrapper.className = 'inline-table-scroll';
    const t = element('table');
    const headers = [block.labelColumn, ...block.columns];
    const head = element('thead');
    const tr = element('tr');
    for (const label of headers) {
      const column = element('th', plain(label));
      column.scope = 'col';
      tr.append(column);
    }
    head.append(tr);
    const body = element('tbody');
    const lines = [headers.map(plain).join('\t')];
    for (const row of block.rows) {
      const r = element('tr');
      const cells = [row.label, ...row.cells.map(cell => cell.text)];
      lines.push(cells.map(plain).join('\t'));
      for (const value of cells) r.append(element('td',plain(value)));
      body.append(r);
    }
    t.append(head,body);
    wrapper.append(t);
    return {wrapper,text:lines.join('\n')};
  }

  let previous = null;
  function show() {
    if (chip.hidden) {
      section.hidden = true;
      previous = null;
      return;
    }
    const id = active.textContent.trim();
    if (!data.nodes[id]) {
      section.hidden = true;
      previous = null;
      return;
    }
    if (id === previous) return;
    previous = id;
    const item = data.nodes[id];
    const panel = data.panels[item.panel];
    const title = item.copyLabel || item.label || heading.textContent.trim();
    const copyText = [title,item.sublabel];
    const bar = element('div');
    bar.className = 'inline-copy-tools';
    const status = element('span');
    status.setAttribute('role','status');
    bar.append(button('复制算子名',() => title,status),button('复制说明和结果',() => copyText.filter(Boolean).join('\n\n'),status),status);
    const scroll = element('div');
    scroll.className = 'inline-node-scroll';
    if (panel) {
      scroll.append(element('h3',panel.title));
      for (const block of panel.blocks) {
        if (block.type === 'comparison') {
          const {wrapper,text} = table(block);
          scroll.append(wrapper);
          copyText.push(text);
        } else if (block.type === 'prose') {
          const content = plain(block.text);
          if (content.trim()) scroll.append(element('p',content));
          copyText.push(content);
        }
      }
    }
    if (item.explanation) {
      scroll.append(element('p',item.explanation));
      copyText.push(item.explanation);
    }
    section.replaceChildren(bar,scroll);
    section.hidden = false;
  }

  const observer = new MutationObserver(show);
  observer.observe(active,{childList:true,characterData:true,subtree:true});
  observer.observe(chip,{attributes:true,attributeFilter:['hidden']});
  show();
})();

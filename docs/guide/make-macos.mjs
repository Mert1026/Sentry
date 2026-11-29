// Builds the macOS user guides (macos.en.html, macos.bg.html) from the Windows guides (guide.*.html).
// Every chapter about the app is kept as it is; the Windows-only parts are replaced with their macOS versions:
// the cover, chapter 2 (installing), the runtime part of chapter 10, chapter 11 and a few single lines.
// The macOS installation content comes from macos-setup.*.html (the setup wizard on a Mac).
//   node docs/guide/make-macos.mjs     then     node docs/guide/build.mjs macos-en macos-bg
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(join(here, name), 'utf8').replace(/\r\n/g, '\n');

const marker = (name) =>
  `<!-- ============================== ${name} ============================== -->`;
function between(text, start, end) {
  const a = text.indexOf(start);
  const b = text.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`Section not found: ${start} … ${end}`);
  return [a, b];
}
function replaceSection(text, start, end, replacement) {
  const [a, b] = between(text, start, end);
  return text.slice(0, a) + replacement + text.slice(b);
}
function sectionBody(text, start, end) {
  const [a, b] = between(text, start, end);
  const section = text.slice(a, b);
  const body = section.slice(
    section.indexOf('</header>') + '</header>'.length,
    section.lastIndexOf('</section>'),
  );
  return body.trim();
}
function must(text, from, to) {
  if (!text.includes(from)) throw new Error(`Text not found: ${from.slice(0, 80)}`);
  return text.split(from).join(to);
}

const languages = {
  en: {
    source: 'guide.en.html',
    setup: 'macos-setup.en.html',
    output: 'macos.en.html',
    title: 'Sentry — User Guide for macOS (beta)',
    chapter3: [
      'See the user guide from chapter 3.',
      'Continue with <a href="#ch-tour">chapter 3</a>.',
    ],
    footer: 'Sentry · User Guide · macOS (beta)',
    cover: [
      '<div><b>Version 2.0.5</b>Windows 11 · WSL2</div>',
      '<div><b>Beta</b>macOS · Apple Silicon</div>',
    ],
    toc: [
      [
        /<li><div><b>Installing<\/b><span>[^<]*<\/span>/,
        '<li><div><b>Installing on a Mac</b><span>What a Mac needs, the setup wizard and removing Sentry</span>',
      ],
      [
        /<span>Providers, application, the WSL runtime and toolchains<\/span>/,
        '<span>Providers, application, the Linux virtual machine and toolchains</span>',
      ],
      [
        /<span>Common problems, and Ubuntu opening as root<\/span>/,
        '<span>Common problems on a Mac</span>',
      ],
    ],
    lines: [
      ['an isolated Linux environment (WSL)', 'an isolated Linux virtual machine'],
      [
        'Windows 11 (64-bit), virtualization turned on, ~10 GB free space, internet and a key for at least one AI\n        provider. <strong>Prepare WSL by hand before installing</strong> (<a href="#ch-install">chapter 2</a>).',
        'A Mac with Apple Silicon (M1 or newer), about 40 GB free space, internet and a key for at least one AI\n        provider (<a href="#ch-install">chapter 2</a>).',
      ],
      ['opens the Windows folder picker', 'opens the folder picker'],
      ['<code>C:\\Projects\\online-shop</code>', '<code>/Users/you/Projects/online-shop</code>'],
      [
        '<li><b>Runtime</b> — which Linux distribution Sentry uses.</li>',
        '<li><b>Runtime</b> — the Linux virtual machine Sentry uses.</li>',
      ],
      [
        /<dt>WSL \/ Ubuntu<\/dt><dd>[^<]*<\/dd>/,
        "<dt>Lima virtual machine</dt><dd>The separate Linux machine (Ubuntu) that Sentry creates on a Mac with Apple's own virtualization. The agents work in it, isolated from your files.</dd>",
      ],
    ],
    install: {
      num: '02',
      title: 'Installing on a Mac',
      lead: 'Copy the app to Applications, open it, and the setup wizard does the rest in two steps.',
      shotsNote: [
        'About the screenshots',
        'The pictures of the app in this guide were taken on Windows. On a Mac the app looks and works the same; only the window buttons differ, and the Runtime page names the Lima virtual machine instead of WSL (<a href="#ch-settings">chapter 10</a>).',
      ],
      removeHeading: 'Removing Sentry',
    },
    runtime: {
      heading: 'Runtime and toolchains',
      intro:
        "On a Mac, Sentry runs the agents in a separate Linux virtual machine (Ubuntu), made with Apple's own virtualization through Lima. The setup wizard creates it; you don't manage it yourself.",
      caption: '<b>The "Runtime" page</b> from the left menu (shown here on Windows).',
      legend: [
        '<li><b>Runtime health</b> — whether the Linux virtual machine is connected. <span class="why">On a Mac it says "Lima connected" and names the Lima instance <code>sentry-linux</code>.</span></li>',
        '<li><b>Versions</b> — Node, protocol and Sentry version in the virtual machine.</li>',
        '<li><b>Local CLI</b> — whether the <code>sentry</code> command can connect.</li>',
        '<li><b>Ready agent</b> — the key is saved, the program is present and the runtime is checked.</li>',
        '<li><b>Configured agent</b> — has a key, but its runtime isn\'t tested yet. <span class="why">It is tested on the first run.</span></li>',
      ],
      settingsNote: [
        'Settings → Runtime on a Mac',
        'It shows the "Lima Runtime": the virtual machine Sentry uses. There is no distribution to choose and no Windows disk space to free, as on Windows.',
      ],
      toolsCaption: '<b>Settings → Toolchains.</b>',
      toolsLegend: [
        '<li><b>Search</b> — by name, version or purpose; "Installed only" hides the rest.</li>',
        '<li><b>Categories</b> — languages, package managers, build tools, QA and security, databases… Open a category to install or remove a version.</li>',
        '<li><b>Custom add-ons</b> — your own tool with your own install command.</li>',
      ],
    },
    trouble: {
      title: 'When something goes wrong',
      lead: 'Common problems on a Mac, and what to do.',
      head: ['What you see', 'What to do'],
      rows: [
        [
          "macOS says it can't check Sentry",
          '<strong>System Settings → Privacy &amp; Security → Open Anyway</strong>, then open Sentry again.',
        ],
        [
          'The setup wizard stops with "Setup failed" and the button says <strong>Retry Installation</strong>',
          'Check the internet connection and the free space, then click <strong>Retry Installation</strong>. A Linux machine that was already created is reused.',
        ],
        [
          'Top right says the runtime is not connected',
          'Open <strong>Runtime</strong> from the left menu and see which check is red. Quit Sentry completely (<kbd>⌘</kbd>+<kbd>Q</kbd>) and open it again.',
        ],
        [
          'An agent is not "Ready", or its run fails at once',
          'The provider key is missing or wrong: <strong>Settings → Providers</strong>. Save the key and choose a model.',
        ],
        [
          "The agents can't run the tests (Node, Python, Java… missing)",
          'Turn on "Allow tool and SDK downloads" before starting, or add the tool in <strong>Settings → Toolchains</strong>.',
        ],
        [
          'A run takes too long',
          'Choose depth <strong>Fast</strong> or lower the time limit in <strong>Settings → Application</strong>. You can also cancel the run — partial results are kept.',
        ],
        [
          'Sentry is slow or the Mac runs out of memory',
          'Close other heavy apps. The virtual machine needs its 6 GB.',
        ],
      ],
    },
  },
  bg: {
    source: 'guide.bg.html',
    setup: 'macos-setup.bg.html',
    output: 'macos.bg.html',
    title: 'Sentry — Ръководство за потребителя за macOS (бета)',
    chapter3: ['Вижте ръководството от глава 3.', 'Продължете с <a href="#ch-tour">глава 3</a>.'],
    footer: 'Sentry · Ръководство · macOS (бета)',
    cover: [
      '<div><b>Версия 2.0.5</b>Windows 11 · WSL2</div>',
      '<div><b>Бета</b>macOS · Apple Silicon</div>',
    ],
    toc: [
      [
        /<li><div><b>Инсталиране<\/b><span>[^<]*<\/span>/,
        '<li><div><b>Инсталиране на Mac</b><span>От какво има нужда Mac-ът, съветникът и премахването на Sentry</span>',
      ],
      [
        /<span>Доставчици, приложение, WSL среда и инструменти<\/span>/,
        '<span>Доставчици, приложение, Linux виртуалната машина и инструменти</span>',
      ],
      [
        /(<li><div><b>Когато нещо не работи<\/b><span>)[^<]*(<\/span>)/,
        '$1Чести проблеми на Mac$2',
      ],
    ],
    lines: [
      ['изолирана Linux среда (WSL)', 'изолирана Linux виртуална машина'],
      [
        /Windows 11 \(64-бит\), включена виртуализация[\s\S]*?<a href="#ch-install">глава 2<\/a>\)\./,
        'Mac с Apple Silicon (M1 или по-нов), около 40 GB свободно място, интернет и ключ за поне един доставчик на AI\n        (<a href="#ch-install">глава 2</a>).',
      ],
      ['отваря прозореца на Windows за избор на папка', 'отваря прозореца за избор на папка'],
      ['<code>C:\\Projects\\online-shop</code>', '<code>/Users/you/Projects/online-shop</code>'],
      [
        '<li><b>Среда за изпълнение</b> — коя Linux дистрибуция използва Sentry.</li>',
        '<li><b>Среда за изпълнение</b> — Linux виртуалната машина, която използва Sentry.</li>',
      ],
      [
        /<dt>WSL \/ Ubuntu<\/dt><dd>[^<]*<\/dd>/,
        '<dt>Lima виртуална машина</dt><dd>Отделната Linux машина (Ubuntu), която Sentry създава на Mac с вградената виртуализация на Apple. Агентите работят в нея, изолирани от вашите файлове.</dd>',
      ],
    ],
    install: {
      num: '02',
      title: 'Инсталиране на Mac',
      lead: 'Копирайте приложението в Applications, отворете го и съветникът свършва останалото в две стъпки.',
      shotsNote: [
        'За снимките',
        'Снимките на приложението в това ръководство са направени на Windows. На Mac приложението изглежда и работи по същия начин; различават се само бутоните на прозореца, а страницата „Среда“ показва Lima виртуалната машина вместо WSL (<a href="#ch-settings">глава 10</a>).',
      ],
      removeHeading: 'Премахване на Sentry',
    },
    runtime: {
      heading: 'Среда и инструменти',
      intro:
        'На Mac Sentry пуска агентите в отделна Linux виртуална машина (Ubuntu), създадена с вградената виртуализация на Apple чрез Lima. Съветникът я създава; не е нужно да я управлявате сами.',
      caption: '<b>Страницата „Среда“</b> от лявото меню (тук на Windows).',
      legend: [
        '<li><b>Здраве на средата</b> — дали Linux виртуалната машина е свързана. <span class="why">На Mac пише „Lima connected“ и името на Lima машината <code>sentry-linux</code>.</span></li>',
        '<li><b>Версии</b> — Node, протокол и версия на Sentry във виртуалната машина.</li>',
        '<li><b>Локален CLI</b> — дали командата <code>sentry</code> може да се свърже.</li>',
        '<li><b>Готов агент</b> — ключът е запазен, програмата е налична и средата е проверена.</li>',
        '<li><b>Конфигуриран агент</b> — има ключ, но средата му още не е проверена. <span class="why">Проверява се при първото изпълнение.</span></li>',
      ],
      settingsNote: [
        'Настройки → Среда за изпълнение на Mac',
        'Показва „Lima Runtime“: виртуалната машина, която използва Sentry. Няма дистрибуция за избор и няма място в Windows за освобождаване, както в Windows.',
      ],
      toolsCaption: '<b>Настройки → Инструменти.</b>',
      toolsLegend: [
        '<li><b>Търсене</b> — по име, версия или предназначение; „Само инсталирани“ скрива останалите.</li>',
        '<li><b>Категории</b> — езици, мениджъри на пакети, компилиране, QA и сигурност, бази данни… Отворете категория, за да инсталирате или премахнете версия.</li>',
        '<li><b>Собствени добавки</b> — ваш инструмент с ваша команда за инсталиране.</li>',
      ],
    },
    trouble: {
      title: 'Когато нещо не работи',
      lead: 'Чести проблеми на Mac и какво да направите.',
      head: ['Какво виждате', 'Какво да направите'],
      rows: [
        [
          'macOS казва, че не може да провери Sentry',
          '<strong>System Settings → Privacy &amp; Security → Open Anyway</strong>, после отворете Sentry отново.',
        ],
        [
          'Съветникът спира с „Setup failed“ и бутонът показва <strong>Retry Installation</strong>',
          'Проверете интернета и свободното място и натиснете <strong>Retry Installation</strong>. Linux машината, ако вече е създадена, се използва повторно.',
        ],
        [
          'Горе вдясно пише, че средата не е свързана',
          'Отворете <strong>Среда</strong> от лявото меню и вижте коя проверка е червена. Затворете Sentry напълно (<kbd>⌘</kbd>+<kbd>Q</kbd>) и го отворете отново.',
        ],
        [
          'Агентът не е „Готов“ или изпълнението му е неуспешно веднага',
          'Липсва или е грешен ключът на доставчика: <strong>Настройки → Доставчици</strong>. Запазете ключа и изберете модел.',
        ],
        [
          'Агентите не могат да пуснат тестовете (липсва Node, Python, Java…)',
          'Включете „Разреши изтегляне на инструменти и SDK“ преди старта или добавете инструмента в <strong>Настройки → Инструменти</strong>.',
        ],
        [
          'Изпълнението трае твърде дълго',
          'Изберете дълбочина <strong>Бързо</strong> или намалете лимита на времето в <strong>Настройки → Приложение</strong>. Можете и да прекъснете изпълнението — частичните резултати се пазят.',
        ],
        [
          'Sentry е бавен или паметта на Mac-а не стига',
          'Затворете други тежки приложения. Виртуалната машина има нужда от своите 6 GB.',
        ],
      ],
    },
  },
};

const chapterHead = (num, title, lead) =>
  `  <header class="chapter-head">\n    <div class="num">${num}</div>\n    <div>\n      <h2>${title}</h2>\n      <p>${lead}</p>\n    </div>\n  </header>\n`;
const note = ([title, text], cls = 'note') =>
  `  <div class="${cls}">\n    <b>${title}</b>\n    <p>${text}</p>\n  </div>\n`;

for (const [code, L] of Object.entries(languages)) {
  let t = read(L.source);
  const setup = read(L.setup);

  // Head: title, no Windows footer stylesheet, macOS footer and print helpers.
  t = t.replace(/<title>[^<]*<\/title>/, `<title>${L.title}</title>`);
  t = t.replace('<link rel="stylesheet" href="guide.en.css" />\n', '');
  t = t.replace(
    '</head>',
    `<style>\n  @page { @bottom-left { content: '${L.footer}'; } }\n  h4:has(+ ol.steps) { break-after: avoid; }\n  ol.steps { break-inside: avoid; }\n</style>\n</head>`,
  );
  t = must(t, L.cover[0], L.cover[1]);
  for (const [from, to] of L.toc) {
    if (!from.test(t)) throw new Error(`${code}: contents line not found: ${from}`);
    t = t.replace(from, to);
  }
  for (const [from, to] of L.lines) {
    if (typeof from === 'string') t = must(t, from, to);
    else {
      if (!from.test(t)) throw new Error(`${code}: line not found: ${from}`);
      t = t.replace(from, to);
    }
  }

  // Chapter 2: installing on a Mac, from the macOS setup guide.
  const before = sectionBody(setup, marker('01 BEFORE'), marker('02 INSTALL'));
  const install = sectionBody(setup, marker('02 INSTALL'), marker('03 PROBLEMS AND REMOVAL'));
  const problems = sectionBody(setup, marker('03 PROBLEMS AND REMOVAL'), '<script');
  const removal = problems.slice(problems.indexOf('<h3>'));
  const I = L.install;
  const chapter2 =
    `${marker('02 INSTALL')}\n<section class="chapter" id="ch-install">\n${chapterHead(I.num, I.title, I.lead)}\n` +
    `  ${before}\n\n${note(I.shotsNote)}\n  ${install}\n</section>\n\n`;
  t = replaceSection(t, marker('02 INSTALL'), marker('03 FIRST LOOK'), chapter2);

  // Chapter 10: the runtime part.
  const R = L.runtime;
  const [rs] = between(t, '<h3>', marker('11 TROUBLESHOOTING'));
  const runtimeStart = t.lastIndexOf(
    '<h3>',
    t.indexOf('img/' + (code === 'en' ? 'en/' : '') + 'environment.jpg'),
  );
  const runtimeEnd = t.lastIndexOf('</section>', t.indexOf(marker('11 TROUBLESHOOTING')));
  if (runtimeStart < rs || runtimeEnd < runtimeStart)
    throw new Error(`${code}: runtime section not found`);
  const old = t.slice(runtimeStart, runtimeEnd);
  const envFigure = old
    .slice(old.indexOf('<figure class="shot">'), old.indexOf('</figure>') + '</figure>'.length)
    .replace(/<figcaption>[\s\S]*?<\/figcaption>/, `<figcaption>${R.caption}</figcaption>`);
  const toolsFigure = old
    .slice(
      old.lastIndexOf('<figure class="shot">'),
      old.lastIndexOf('</figure>') + '</figure>'.length,
    )
    .replace(/<figcaption>[\s\S]*?<\/figcaption>/, `<figcaption>${R.toolsCaption}</figcaption>`)
    .replace(/>3<\/i>/, '>1</i>')
    .replace(/>4<\/i>/, '>2</i>')
    .replace(/>5<\/i>/, '>3</i>');
  const runtime =
    `<h3>${R.heading}</h3>\n  <p>${R.intro}</p>\n  ${envFigure}\n  <ol class="legend two">\n    ${R.legend.join('\n    ')}\n  </ol>\n\n` +
    `${note(R.settingsNote)}\n  <div class="cols">\n    ${toolsFigure}\n    <ol class="legend">\n      ${R.toolsLegend.join('\n      ')}\n    </ol>\n  </div>\n`;
  t = t.slice(0, runtimeStart) + runtime + t.slice(runtimeEnd);

  // Chapter 11: problems on a Mac.
  const T = L.trouble;
  const rows = T.rows.map(([a, b]) => `    <tr><td>${a}</td><td>${b}</td></tr>`).join('\n');
  const chapter11 =
    `${marker('11 TROUBLESHOOTING')}\n<section class="chapter" id="ch-trouble">\n${chapterHead('11', T.title, T.lead)}\n` +
    `  <table class="grid">\n    <tr><th style="width:52mm">${T.head[0]}</th><th>${T.head[1]}</th></tr>\n${rows}\n  </table>\n\n  ${removal}\n</section>\n\n`;
  t = replaceSection(t, marker('11 TROUBLESHOOTING'), marker('12 GLOSSARY'), chapter11);

  t = must(t, L.chapter3[0], L.chapter3[1]);
  writeFileSync(join(here, L.output), t);
  console.log('Wrote ' + L.output);
}

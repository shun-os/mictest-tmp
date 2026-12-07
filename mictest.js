// マイク比較: 周りの音と声の大きさ、認識の正しさを条件ごとに記録する
const SENTENCES = [
    'ラストがやばかった。鳥肌がたった。',
    '最初は少し退屈だったけど、途中から一気に引き込まれた。',
    'お父さんと娘のところは普通に泣いた。あと音楽がずるい。',
];
const NOISE_MS = 3000; // 周りの音を測る時間
const STORAGE_KEY = 'afterTalkMicTests';
const HEADERS = ['日時', '場所', 'マイク', '声', '文', '周りの音(dB)', '声(dB)', '差(dB)', '正しさ', '認識した文'];

const $ = (id) => document.getElementById(id);
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
// スマホでは、音量を測るマイクを開いたままだと音声認識がマイクを使えないことがある
const IS_MOBILE = navigator.userAgentData?.mobile ?? /Android|iPhone|iPad|iPod/.test(navigator.userAgent);
// iPhone の Chrome などは中身が Safari と同じで、音声認識が何も返さない
const IS_IOS_OTHER_BROWSER = /CriOS|FxiOS|EdgiOS|OPiOS/.test(navigator.userAgent);
// iPhone・iPad(iPadはMacと名乗ることがある)
const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

// iPhone では、周りの音を測ると音声認識が何も返さないことがあるので、最初は外しておく
$('measure-noise').checked = !IS_IOS;

// 音声認識がどこまで動いたかを表示する(動かないときの原因探し用)
function note(step) {
    if (!session) return;
    session.steps.push(step);
    $('steps').textContent = `音声認識: ${session.steps.join(' → ')}`;
}

let session = null; // 測定中の状態

SENTENCES.forEach((_, i) => $('sentence-select').add(new Option(`文${i + 1}`, i)));
function showSentence() {
    $('sentence').textContent = SENTENCES[$('sentence-select').value];
}
$('sentence-select').addEventListener('change', showSentence);
showSentence();

// ---------- 正しさの計算 ----------

const simplify = (text) => text.normalize('NFKC').replace(/[\s、。，．,.!?！？「」]/g, '');

// 何文字直せば同じになるか(編集距離)
function editDistance(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) {
            row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        prev = row;
    }
    return prev[b.length];
}

function accuracy(expected, heard) {
    const a = simplify(expected);
    return Math.max(0, Math.round((1 - editDistance(a, simplify(heard)) / a.length) * 100));
}

// ---------- 音の大きさ ----------

// 並べたときの指定の位置の値(0.5なら真ん中)
function percentile(values, p) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((x, y) => x - y);
    return Math.round(sorted[Math.floor((sorted.length - 1) * p)]);
}

async function startMeter() {
    // 大きさを正しく測るため、自動の音量調整や雑音除去は切る
    const stream = await navigator.mediaDevices.getUserMedia({
        audio: { autoGainControl: false, noiseSuppression: false, echoCancellation: false },
    });
    const context = new AudioContext();
    context.resume(); // 完了は待たない(待つと環境によって先へ進まないことがある)
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);

    const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
        const db = 20 * Math.log10(Math.max(rms, 1e-6)); // 0が最大、小さいほどマイナス
        $('meter').style.width = `${Math.max(0, Math.min(100, (db + 70) * 1.6))}%`;
        if (session) (session.reading ? session.voice : session.noise).push(db);
    }, 50);

    $('device').textContent = `使っているマイク: ${stream.getAudioTracks()[0]?.label || '不明'}`;

    return () => {
        clearInterval(timer);
        stream.getTracks().forEach((track) => track.stop());
        context.close();
        $('meter').style.width = '0';
    };
}

// ---------- 測定 ----------

function setRunning(running) {
    $('start').disabled = running;
    $('stop').disabled = true;
    ['place', 'mic', 'voice', 'sentence-select', 'measure-noise'].forEach((id) => { $(id).disabled = running; });
}

function finish(message) {
    session.stopMeter?.();
    session = null;
    setRunning(false);
    $('status').textContent = message;
}

function startRecognition() {
    const recognition = new Recognition();
    recognition.lang = 'ja-JP';
    recognition.continuous = true;
    recognition.interimResults = true;

    let interim = '';
    recognition.onstart = () => note('開始');
    recognition.onspeechstart = () => note('声を検出');
    recognition.onresult = (event) => {
        if (!session.gotResult) {
            session.gotResult = true;
            note('文字を受信');
        }
        interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
            const text = event.results[i][0].transcript;
            if (event.results[i].isFinal) session.finalText += text;
            else interim += text;
        }
        session.interim = interim;
        $('heard').textContent = session.finalText + interim;
    };
    recognition.onerror = (event) => {
        note(`エラー(${event.error})`);
        // 「声がない」は結果として0%を記録する。それ以外は測定できていない
        if (event.error !== 'no-speech' && event.error !== 'aborted') session.error = event.error;
    };
    recognition.onend = () => {
        if (!session) return;
        note('終了');
        if (session.error) {
            const reasons = {
                'network': '音声認識に接続できません。対応したブラウザで開いているか、通信を確認してください',
                'not-allowed': 'マイクの使用を許可してください',
                'audio-capture': 'マイクが見つかりません',
            };
            finish(`測定できませんでした: ${reasons[session.error] || session.error}`);
        } else if (session.stopping) {
            save();
        } else {
            recognition.start(); // 途中で勝手に終わった場合は続ける
        }
    };
    // 実際に聞き始めてから読んでもらう(スマホは聞き始めるまで時間がかかり、最初の言葉を取りこぼす)
    let readyTimer = null;
    const askToRead = () => {
        clearTimeout(readyTimer);
        if (!session || session.stopping || !$('stop').disabled) return;
        $('stop').disabled = false;
        $('status').textContent = '上の文を読んでください。読み終わったら「読み終わった」を押します';
    };
    recognition.onaudiostart = () => {
        note('音を受信');
        askToRead();
    };
    readyTimer = setTimeout(askToRead, 3000); // 合図が来ないブラウザ用
    recognition.start();
    session.recognition = recognition;
}

if (IS_IOS_OTHER_BROWSER) {
    $('status').textContent = 'iPhoneのこのブラウザでは音声認識が使えません。Safariで開いてください';
    $('start').disabled = true;
}

$('start').addEventListener('click', async () => {
    if (!Recognition) {
        $('status').textContent = 'このブラウザは音声認識に対応していません。AndroidとパソコンはChrome、iPhoneはSafariで開いてください';
        return;
    }
    setRunning(true);
    session = { noise: [], voice: [], reading: false, finalText: '', interim: '', error: '', stopping: false, steps: [], gotResult: false };
    $('heard').textContent = '';
    $('steps').textContent = '';

    if (!$('measure-noise').checked) {
        // 押したその場で始める(iPhone は、ボタンを押した直後でないと音声認識が動かないことがある)
        session.reading = true;
        session.noNoise = true;
        $('status').textContent = '準備しています。まだ読まないでください…';
        startRecognition();
        return;
    }

    try {
        session.stopMeter = await startMeter();
    } catch (e) {
        console.error(e);
        finish('マイクを使えません。使用を許可してください');
        return;
    }
    $('status').textContent = '周りの音を測っています。声を出さずに待ってください…';
    setTimeout(() => {
        session.reading = true;
        if (IS_MOBILE) {
            // 周りの音だけ測って、マイクを音声認識に譲る(声の大きさは測らない)
            session.stopMeter();
            session.stopMeter = null;
        }
        $('status').textContent = '準備しています。まだ読まないでください…';
        startRecognition();
    }, NOISE_MS);
});

$('stop').addEventListener('click', () => {
    $('stop').disabled = true;
    session.stopping = true;
    $('status').textContent = '確定を待っています…';
    // 最後の言葉が確定するまで少し待ってから止める
    setTimeout(() => session?.recognition.stop(), 800);
});

// ---------- 記録 ----------

function load() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
    } catch (e) {
        console.error(e);
        return [];
    }
}

function save() {
    const expected = SENTENCES[$('sentence-select').value];
    const heard = session.finalText || session.interim;
    let noise = percentile(session.noise, 0.5);
    let voice = percentile(session.voice, 0.9); // 読んでいる間の大きい方の音を声とする
    // -120dBは音がまったく取れていない値なので、測れなかったものとして扱う
    if (noise <= -120) noise = null;
    if (voice <= -120) voice = null;
    // マイクから音が取れていなければ、0%として残さない
    if (!session.noNoise && noise === null && !heard) {
        finish('マイクの音が取れませんでした。ページを読み込み直してから、もう一度試してください');
        return;
    }
    const score = accuracy(expected, heard);

    const row = [
        new Date().toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }),
        $('place').value, $('mic').value, $('voice').value,
        `文${Number($('sentence-select').value) + 1}`,
        session.noNoise ? '測らず' : (noise ?? '-'), voice ?? '-', noise === null || voice === null ? '-' : voice - noise,
        `${score}%`,
        heard || '(何も認識できず)',
    ];
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...load(), row]));
    render();
    finish(`記録しました。正しさ ${score}%`);
}

function render() {
    $('head').replaceChildren(tableRow(HEADERS, 'th'));
    $('rows').replaceChildren(...load().map((row) => tableRow(row, 'td')));
}

function tableRow(values, tag) {
    const tr = document.createElement('tr');
    values.forEach((value) => {
        const cell = document.createElement(tag);
        cell.textContent = value;
        tr.append(cell);
    });
    return tr;
}

$('undo').addEventListener('click', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(load().slice(0, -1)));
    render();
});

$('copy').addEventListener('click', async () => {
    const table = [HEADERS, ...load()];
    const escape = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = '<table border="1">' + table.map((r) =>
        '<tr>' + r.map((c) => `<td>${escape(c)}</td>`).join('') + '</tr>').join('') + '</table>';
    const text = table.map((r) => r.join('\t')).join('\n');
    try {
        await navigator.clipboard.write([new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([text], { type: 'text/plain' }),
        })]);
        $('copy-status').textContent = `${table.length - 1}件をコピーしました`;
    } catch (e) {
        console.error(e);
        $('copy-status').textContent = 'コピーできませんでした。表を選択してコピーしてください';
    }
});

render();

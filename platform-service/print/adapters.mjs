// ============================================================
//  محوّلات الطباعة — شبكة ESC/POS وملف محلي
//  ------------------------------------------------------------
//  * لا تبعية سحابية ولا مكتبة مدفوعة.
//  * طابعة المتصفح لا تُطبع هنا؛ يطبعها العميل ثم يؤكد المهمة.
//  * النص UTF-8. بعض الطابعات القديمة تحتاج ضبط صفحة ترميز عربية.
// ============================================================
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';

const ESC = '\x1b';
const GS = '\x1d';
const INIT = `${ESC}@`;
const CUT = `${GS}V\x00`;

function sendNetwork({ host, port = 9100, timeoutMs = 6000, text = '' }) {
    return new Promise((resolve, reject) => {
        const socket = new net.Socket();
        let settled = false;
        const finish = (error = null) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            if (error) reject(error);
            else resolve();
        };
        socket.setTimeout(timeoutMs);
        socket.once('timeout', () => finish(new Error(`انتهت مهلة اتصال الطابعة ${host}:${port}`)));
        socket.once('error', error => finish(error));
        socket.connect(port, host, () => {
            const payload = Buffer.from(`${INIT}${text}${CUT}`, 'utf8');
            socket.write(payload, error => {
                if (error) finish(error);
                else socket.end(() => finish());
            });
        });
    });
}

function runCommand(command, args, { timeoutMs = 6000, env = {} } = {}) {
    return new Promise((resolve, reject) => {
        execFile(command, args, { timeout: timeoutMs, env: { ...process.env, ...env }, windowsHide: true }, error => {
            if (error) reject(error);
            else resolve();
        });
    });
}

/**
 * طباعة عبر طابور نظام التشغيل (Windows Out-Printer / CUPS lp).
 * تعمل فقط في نسخة سطح المكتب حيث الخدمة على نفس جهاز الطابعة.
 */
async function sendSystemPrinter({ printerName = '', text = '', timeoutMs = 6000 } = {}) {
    const name = String(printerName || '').trim();
    if (!name) throw new Error('اسم طابعة النظام غير مضبوط');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'lamsa-print-'));
    const file = path.join(dir, 'job.txt');
    try {
        await writeFile(file, String(text || ''), { encoding: 'utf8', mode: 0o600 });
        if (process.platform === 'win32') {
            await runCommand('powershell.exe', [
                '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                '-Command',
                'Get-Content -LiteralPath $env:LAMSA_PRINT_FILE -Raw -Encoding UTF8 | Out-Printer -Name $env:LAMSA_PRINT_PRINTER'
            ], { timeoutMs, env: { LAMSA_PRINT_FILE: file, LAMSA_PRINT_PRINTER: name } });
            return { channel: 'system' };
        }
        await runCommand('lp', ['-d', name, file], { timeoutMs });
        return { channel: 'system' };
    } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
}

export function createPrintAdapter({ timeoutMs = 6000, allowSystem = false } = {}) {
    async function print(job, printer = {}) {
        if (job.printerType === 'system') {
            if (!allowSystem) throw new Error('طباعة النظام متاحة في نسخة سطح المكتب فقط');
            await sendSystemPrinter({ printerName: printer.host || printer.name, text: job.payload || '', timeoutMs });
            return { channel: 'system' };
        }
        if (job.printerType === 'network') {
            if (!printer.host) throw new Error('عنوان الطابعة الشبكية غير مضبوط');
            await sendNetwork({ host: printer.host, port: printer.port || 9100, timeoutMs, text: job.payload || '' });
            return { channel: 'network' };
        }
        if (job.printerType === 'file') {
            if (!printer.host) throw new Error('مسار ملف الطباعة غير مضبوط');
            await appendFile(printer.host, `${job.payload || ''}\n`, 'utf8');
            return { channel: 'file' };
        }
        throw new Error('طابعة المتصفح تُطبع من واجهة المطبخ');
    }
    return { print };
}

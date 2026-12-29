// ============================================================
//  محوّلات الطباعة — شبكة ESC/POS وملف محلي
//  ------------------------------------------------------------
//  * لا تبعية سحابية ولا مكتبة مدفوعة.
//  * طابعة المتصفح لا تُطبع هنا؛ يطبعها العميل ثم يؤكد المهمة.
//  * النص UTF-8. بعض الطابعات القديمة تحتاج ضبط صفحة ترميز عربية.
// ============================================================
import net from 'node:net';
import { appendFile } from 'node:fs/promises';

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

export function createPrintAdapter({ timeoutMs = 6000 } = {}) {
    async function print(job, printer = {}) {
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

// ============================================================
//  Lamsa Ops — عميل SSE مع إعادة اتصال واستئناف Last-Event-ID
//  ------------------------------------------------------------
//  * التوثيق في الترويسات فقط (لا توكن في الرابط).
//  * يعيد المحاولة بتراجع أسّي حتى 30 ثانية.
//  * يرسل آخر id عند إعادة الاتصال، ويتعامل مع reset/gap.
// ============================================================
import { OPS_APP_VERSION } from '../core/version.js';

function parseFrame(frame) {
    let id = null;
    let event = 'message';
    const data = [];
    for (const rawLine of frame.split(/\r?\n/)) {
        if (!rawLine || rawLine.startsWith(':')) continue;
        const index = rawLine.indexOf(':');
        const field = index >= 0 ? rawLine.slice(0, index) : rawLine;
        let value = index >= 0 ? rawLine.slice(index + 1) : '';
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'id') id = value;
        else if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
    }
    if (!data.length) return null;
    let payload = null;
    try { payload = JSON.parse(data.join('\n')); } catch { payload = data.join('\n'); }
    return { id, event, data: payload };
}

export function createEventStream({
    transport,
    channels = 'kitchen',
    branchId = null,
    fetchImpl = globalThis.fetch,
    onEvent = null,
    onStatus = null,
    initialLastEventId = 0,
    maxDelayMs = 30000,
    heartbeatTimeoutMs = 60000
} = {}) {
    if (!transport?.baseUrl) throw new Error('SSE يتطلب ناقل خدمة محلية');
    let closed = false;
    let attempt = 0;
    let controller = null;
    let reconnectTimer = null;
    let heartbeatTimer = null;
    let status = 'connecting';
    let lastEventId = Number(initialLastEventId) || 0;

    function setStatus(next, detail = null) {
        status = next;
        try { onStatus?.({ status: next, lastEventId, ...(detail || {}) }); } catch { /* ignore */ }
    }

    function clearHeartbeat() {
        if (heartbeatTimer) clearTimeout(heartbeatTimer);
        heartbeatTimer = null;
    }

    function armHeartbeat() {
        clearHeartbeat();
        heartbeatTimer = setTimeout(() => {
            if (closed) return;
            try { controller?.abort(); } catch { /* ignore */ }
        }, heartbeatTimeoutMs);
    }

    function scheduleReconnect() {
        if (closed) return;
        attempt += 1;
        const delay = Math.min(maxDelayMs, 1500 * Math.pow(2, Math.min(attempt - 1, 4)));
        setStatus('reconnecting', { delay, attempt });
        reconnectTimer = setTimeout(connect, delay);
    }

    async function connect() {
        if (closed) return;
        reconnectTimer = null;
        controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        setStatus(attempt ? 'reconnecting' : 'connecting', { attempt });
        try {
            const token = typeof transport.getToken === 'function' ? await transport.getToken() : null;
            const params = new URLSearchParams({ channels });
            if (branchId) params.set('branchId', branchId);
            const response = await fetchImpl(`${transport.baseUrl}/api/v1/events?${params.toString()}`, {
                method: 'GET',
                headers: {
                    accept: 'text/event-stream',
                    'cache-control': 'no-cache',
                    'x-device-key': transport.deviceKey,
                    'x-lamsa-client': 'ops',
                    'x-app-version': OPS_APP_VERSION,
                    ...(token ? { authorization: `Bearer ${token}` } : {}),
                    ...(lastEventId > 0 ? { 'last-event-id': String(lastEventId) } : {})
                },
                signal: controller?.signal
            });
            if (!response.ok) {
                const payload = await response.json().catch(() => ({}));
                const error = new Error(payload?.message || `HTTP ${response.status}`);
                error.status = response.status;
                throw error;
            }
            if (!response.body) throw new Error('استجابة SSE بلا جسم');
            attempt = 0;
            armHeartbeat();
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            while (!closed) {
                const { value, done } = await reader.read();
                if (done) break;
                armHeartbeat();
                buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
                let index = buffer.indexOf('\n\n');
                while (index >= 0) {
                    const frame = buffer.slice(0, index);
                    buffer = buffer.slice(index + 2);
                    const event = parseFrame(frame);
                    if (event) {
                        const previousId = lastEventId;
                        if (event.id && /^\d+$/.test(event.id)) lastEventId = Number(event.id);
                        const duplicate = event.id && /^\d+$/.test(event.id)
                            && Number(event.id) <= previousId
                            && !['ready', 'reset'].includes(event.event);
                        if (duplicate) { index = buffer.indexOf('\n\n'); continue; }
                        if (event.event === 'ready') setStatus('live');
                        if (event.event === 'ping') { /* نبضة */ }
                        else if (event.event === 'reset') {
                            setStatus('live', { reset: true });
                            try { onEvent?.({ ...event, lastEventId }); } catch { /* ignore */ }
                        } else {
                            try { onEvent?.({ ...event, lastEventId }); } catch (error) { console.warn('[sse] handler', error?.message); }
                        }
                    }
                    index = buffer.indexOf('\n\n');
                }
            }
            if (!closed) {
                setStatus('reconnecting');
                scheduleReconnect();
            }
        } catch (error) {
            if (closed) return;
            if (error?.name === 'AbortError' && !closed) {
                // قد تكون نبضة مفقودة؛ نعيد الاتصال بنفس آخر id
                try { controller?.abort(); } catch { /* ignore */ }
            }
            setStatus(error?.status === 401 || error?.status === 403 ? 'denied' : 'offline', {
                error: error?.message || 'انقطع البث', code: error?.status || null
            });
            scheduleReconnect();
        } finally {
            clearHeartbeat();
        }
    }

    connect();

    return {
        close() {
            closed = true;
            clearHeartbeat();
            if (reconnectTimer) clearTimeout(reconnectTimer);
            try { controller?.abort(); } catch { /* ignore */ }
            setStatus('closed');
        },
        reconnect() {
            if (closed) return;
            try { controller?.abort(); } catch { /* ignore */ }
            attempt = 0;
            connect();
        },
        status: () => status,
        lastEventId: () => lastEventId
    };
}

import { spawn } from 'node:child_process';

export async function fetchUrlWithCurl(url: string): Promise<string | null> {
    return new Promise((resolve) => {
        // stderr ignorato: con Bun, se nessuno lo legge, 'close' non arriva mai
        const curl = spawn('curl', ['-sS', '--max-time', '20', url], {
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        let output = '';

        curl.stdout.setEncoding('utf8');
        curl.stdout.on('data', (data) => {
            output += data;
        });

        curl.on('close', (code) => {
            if (code === 0) {
                resolve(output);
            } else {
                resolve(null);
            }
        });

        curl.on('error', () => {
            resolve(null);
        });
    });
}

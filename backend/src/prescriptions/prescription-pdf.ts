import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { Browser } from 'puppeteer-core';
import { loadPuppeteer } from '../documents/puppeteer-loader.cjs';
import { AuthHttpError } from '../auth/http-policy';
import {
  MAX_PRESCRIPTION_PDF_BYTES,
  prescriptionHtml,
  type PrescriptionDocument,
} from './prescription-document';

function unavailable(): never {
  throw new AuthHttpError(
    503,
    'PDF_UNAVAILABLE',
    'Prescription PDF is temporarily unavailable. Check the local browser setup.',
  );
}
export function chromePath(): string {
  const configured = process.env.MEDCORE_CHROME_PATH;
  if (configured !== undefined) {
    if (!isAbsolute(configured) || !existsSync(configured)) unavailable();
    return configured;
  }
  const candidates =
    process.platform === 'win32'
      ? [
          process.env.ProgramFiles,
          process.env['ProgramFiles(x86)'],
          process.env.LOCALAPPDATA,
        ]
          .filter((p): p is string => !!p)
          .flatMap((p) => [
            join(p, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          ])
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : [
            '/usr/bin/google-chrome-stable',
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
          ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) unavailable();
  return found;
}
let running = 0;
export async function renderPrescriptionPdf(
  doc: PrescriptionDocument,
  signature: Buffer,
): Promise<Buffer> {
  if (running >= 2)
    throw new AuthHttpError(
      503,
      'PDF_BUSY',
      'PDF service is busy. Please try again.',
    );
  running++;
  let browser: Browser | undefined;
  try {
    const puppeteer = await loadPuppeteer();
    browser = await puppeteer.launch({
      executablePath: chromePath(),
      headless: true,
      pipe: true,
      timeout: 12000,
      protocolTimeout: 15000,
      args: [
        '--disable-background-networking',
        '--disable-sync',
        '--disable-component-update',
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      void (
        request.url().startsWith('data:image/png;base64,') ||
        request.url() === 'about:blank'
          ? request.continue()
          : request.abort()
      ).catch(() => undefined);
    });
    await page.setContent(prescriptionHtml(doc, signature), {
      waitUntil: 'load',
      timeout: 10000,
    });
    if (
      !(await page.$eval(
        'img',
        (image) =>
          image.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
      ))
    )
      unavailable();
    const bytes = Buffer.from(
      await page.pdf({
        preferCSSPageSize: true,
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate:
          '<div style="font-family:Arial;font-size:8px;color:#53696b;width:100%;text-align:center;">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
        timeout: 10000,
      }),
    );
    if (
      bytes.length < 100 ||
      bytes.length > MAX_PRESCRIPTION_PDF_BYTES ||
      bytes.subarray(0, 5).toString('ascii') !== '%PDF-'
    )
      unavailable();
    return bytes;
  } catch {
    return unavailable();
  } finally {
    try {
      if (browser) await browser.close();
    } catch {
      browser?.process()?.kill();
    } finally {
      running--;
    }
  }
}

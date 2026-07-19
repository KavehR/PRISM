<?php
/**
 * cors-proxy.php — minimal CORS-defeating reverse proxy for oceanographic
 * data servers that don't emit Access-Control-Allow-Origin (HYCOM,
 * CoastWatch, etc.). Streams GET/HEAD to an allowlisted upstream host.
 *
 * Custom URL to enter in PRISM Remote Data Stream panel:
 *   http://localhost/prism/api/cors-proxy.php/tds.hycom.org/thredds
 *
 * The protocol loader appends /dodsC/...?query and Apache delivers them
 * as PATH_INFO + QUERY_STRING. Reassembled here and curled upstream.
 *
 * Security:
 *   - HTTPS upstream only
 *   - Host allowlist (no SSRF surface beyond known oceanographic servers)
 *   - GET/HEAD only
 *   - Inbound Authorization forwarded only to allowlisted hosts (CMEMS etc.)
 *   - Cookie not forwarded
 */

declare(strict_types=1);

const ALLOWED_HOSTS = [
    'tds.hycom.org',
    'coastwatch.pfeg.noaa.gov',
    'upwell.pfeg.noaa.gov',
    'oceanwatch.pfeg.noaa.gov',
    'polarwatch.noaa.gov',
    'my.cmems-du.eu',
    'nrt.cmems-du.eu',
    'earthquake.usgs.gov',
    'rest.kegg.jp',
    'string-db.org',
];

const TIMEOUT_SECONDS    = 60;
const CONNECT_TIMEOUT    = 10;
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, HEAD, OPTIONS');
header('Access-Control-Allow-Headers: Accept, Range, Authorization');
header('Access-Control-Max-Age: 86400');

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}
if ($method !== 'GET' && $method !== 'HEAD') {
    http_response_code(405);
    header('Allow: GET, HEAD, OPTIONS');
    header('Content-Type: text/plain; charset=utf-8');
    exit('Method not allowed');
}

$pathInfo = ltrim($_SERVER['PATH_INFO'] ?? '', '/');
if ($pathInfo === '') {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Missing upstream path. Use /<host>/<path...>');
}

$slashPos = strpos($pathInfo, '/');
if ($slashPos === false) {
    $host = $pathInfo;
    $rest = '/';
} else {
    $host = substr($pathInfo, 0, $slashPos);
    $rest = substr($pathInfo, $slashPos);
}

if (!in_array($host, ALLOWED_HOSTS, true)) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Host not allowed: ' . htmlspecialchars($host, ENT_QUOTES, 'UTF-8'));
}

$query = $_SERVER['QUERY_STRING'] ?? '';
$upstream = 'https://' . $host . $rest . ($query !== '' ? '?' . $query : '');

while (ob_get_level() > 0) {
    ob_end_clean();
}

$written = 0;
$headersReceived = false;

$ch = curl_init($upstream);
curl_setopt_array($ch, [
    CURLOPT_FOLLOWLOCATION  => true,
    CURLOPT_MAXREDIRS       => 5,
    CURLOPT_PROTOCOLS       => CURLPROTO_HTTPS,
    CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
    CURLOPT_NOBODY          => ($method === 'HEAD'),
    CURLOPT_HEADER          => false,
    CURLOPT_RETURNTRANSFER  => false,
    CURLOPT_CONNECTTIMEOUT  => CONNECT_TIMEOUT,
    CURLOPT_TIMEOUT         => TIMEOUT_SECONDS,
    CURLOPT_USERAGENT       => 'PRISM-CORS-Proxy/1.0 (+local)',
    CURLOPT_HTTPHEADER      => array_filter([
        isset($_SERVER['HTTP_RANGE']) ? 'Range: ' . $_SERVER['HTTP_RANGE'] : null,
        isset($_SERVER['HTTP_AUTHORIZATION']) ? 'Authorization: ' . $_SERVER['HTTP_AUTHORIZATION'] : null,
        'Accept: */*',
    ]),
    CURLOPT_HEADERFUNCTION  => function ($_ch, string $headerLine) use (&$headersReceived) {
        $trim = trim($headerLine);
        if ($trim === '') {
            return strlen($headerLine);
        }
        if (preg_match('#^HTTP/[\d.]+\s+(\d+)#i', $trim, $m)) {
            http_response_code((int) $m[1]);
            $headersReceived = true;
            return strlen($headerLine);
        }
        $colon = strpos($trim, ':');
        if ($colon === false) {
            return strlen($headerLine);
        }
        $name = strtolower(substr($trim, 0, $colon));
        $hopByHop = [
            'transfer-encoding', 'connection', 'keep-alive',
            'proxy-authenticate', 'proxy-authorization',
            'te', 'trailer', 'upgrade',
            'access-control-allow-origin',
            'access-control-allow-methods',
            'access-control-allow-headers',
            'access-control-max-age',
        ];
        if (in_array($name, $hopByHop, true)) {
            return strlen($headerLine);
        }
        header($trim, false);
        return strlen($headerLine);
    },
    CURLOPT_WRITEFUNCTION   => function ($_ch, string $chunk) use (&$written) {
        $len = strlen($chunk);
        if ($written + $len > MAX_RESPONSE_BYTES) {
            return 0;
        }
        $written += $len;
        echo $chunk;
        @flush();
        return $len;
    },
]);

$ok  = curl_exec($ch);
$err = curl_error($ch);
curl_close($ch);

if (!$headersReceived) {
    http_response_code(502);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Bad Gateway: ' . ($err !== '' ? $err : 'no response from upstream');
}

<?php
/**
 * cors-proxy.php — minimal CORS-defeating reverse proxy for oceanographic
 * data servers that don't emit Access-Control-Allow-Origin (HYCOM,
 * CoastWatch, etc.). Streams GET/HEAD to an allowlisted upstream host.
 *
 * Custom URL to enter in PRISM Remote Data Stream panel:
 *   <PRISM root>/api/cors-proxy.php/tds.hycom.org/thredds
 *
 * The protocol loader appends /dodsC/...?query and Apache delivers them
 * as PATH_INFO + QUERY_STRING. Reassembled here and curled upstream.
 *
 * Security:
 *   - HTTPS upstream only
 *   - Host allowlist: proxyHosts of data/servers.json (no SSRF surface beyond
 *     the hosts this install names); missing or broken file: every host refused
 *   - Redirects followed by the proxy itself, only to listed hosts over HTTPS;
 *     only the final answer's status and headers reach the client
 *   - GET/HEAD only
 *   - Inbound Authorization forwarded only to the host it was sent for
 *   - Cookie not forwarded
 */

declare(strict_types=1);

const SERVERS_FILE   = __DIR__ . '/../data/servers.json';
const SERVERS_FORMAT = 'prism-servers/v1';

const TIMEOUT_SECONDS    = 60;
const CONNECT_TIMEOUT    = 10;
const MAX_RESPONSE_BYTES = 256 * 1024 * 1024;
const MAX_REDIRECTS      = 5;

/** Response headers the proxy never passes on (hop-by-hop, and its own CORS answer). */
const NOT_PASSED_ON = [
    'transfer-encoding', 'connection', 'keep-alive',
    'proxy-authenticate', 'proxy-authorization',
    'te', 'trailer', 'upgrade',
    'access-control-allow-origin',
    'access-control-allow-methods',
    'access-control-allow-headers',
    'access-control-max-age',
];

/** @return string[] The hosts data/servers.json lets the proxy reach; none without a readable file. */
function allowedHosts(): array
{
    $text = is_file(SERVERS_FILE) ? file_get_contents(SERVERS_FILE) : false;
    $file = $text === false ? null : json_decode($text, true);
    if (!is_array($file) || ($file['format'] ?? null) !== SERVERS_FORMAT || !is_array($file['proxyHosts'] ?? null)) {
        return [];
    }
    return array_values(array_filter($file['proxyHosts'], 'is_string'));
}

/** Where a redirect points, absolute: its Location read against the address that answered. */
function redirectTarget(string $from, string $location): ?string
{
    if (preg_match('#^[a-z][a-z\d+.-]*:#i', $location)) {
        return $location;
    }
    $base = parse_url($from);
    if (!is_array($base) || !isset($base['scheme'], $base['host'])) {
        return null;
    }
    if (str_starts_with($location, '//')) {
        return $base['scheme'] . ':' . $location;
    }
    $origin = $base['scheme'] . '://' . $base['host'] . (isset($base['port']) ? ':' . $base['port'] : '');
    $path = $base['path'] ?? '/';
    if (str_starts_with($location, '/')) {
        return $origin . $location;
    }
    if (str_starts_with($location, '?')) {
        return $origin . $path . $location;
    }
    return $origin . preg_replace('#[^/]*$#', '', $path) . $location;
}

/** Whether the proxy may follow a redirect to that address: HTTPS, its default port, a listed host. */
function mayFollow(string $url, array $hosts): bool
{
    $p = parse_url($url);
    if (!is_array($p) || strtolower($p['scheme'] ?? '') !== 'https' || isset($p['user']) || isset($p['pass'])) {
        return false;
    }
    if (isset($p['port']) && (int) $p['port'] !== 443) {
        return false;
    }
    return in_array(strtolower($p['host'] ?? ''), $hosts, true);
}

/** A plain-text error answer, unless the upstream's own answer has begun. */
function fail(int $status, string $message): void
{
    if (headers_sent()) {
        return;
    }
    http_response_code($status);
    header('Content-Type: text/plain; charset=utf-8');
    echo $message;
}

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

$hosts = allowedHosts();
if (!in_array($host, $hosts, true)) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Host not allowed: ' . htmlspecialchars($host, ENT_QUOTES, 'UTF-8'));
}

$query = $_SERVER['QUERY_STRING'] ?? '';
$url = 'https://' . $host . $rest . ($query !== '' ? '?' . $query : '');

while (ob_get_level() > 0) {
    ob_end_clean();
}

// One request per answer: a redirect is followed here, to a listed host only,
// and only the final answer's status, headers and body reach the client.
for ($hop = 0; ; $hop++) {
    $status = 0;
    $headers = [];
    $location = null;
    $sent = false;
    $written = 0;
    $isRedirect = static function () use (&$status, &$location): bool {
        return $status >= 300 && $status < 400 && $location !== null;
    };
    $sendHead = static function () use (&$status, &$headers, &$sent): void {
        http_response_code($status);
        foreach ($headers as $line) {
            header($line, false);
        }
        $sent = true;
    };

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_FOLLOWLOCATION  => false,
        CURLOPT_PROTOCOLS       => CURLPROTO_HTTPS,
        CURLOPT_NOBODY          => ($method === 'HEAD'),
        CURLOPT_HEADER          => false,
        CURLOPT_RETURNTRANSFER  => false,
        CURLOPT_CONNECTTIMEOUT  => CONNECT_TIMEOUT,
        CURLOPT_TIMEOUT         => TIMEOUT_SECONDS,
        CURLOPT_USERAGENT       => 'PRISM-CORS-Proxy/1.0 (+local)',
        CURLOPT_HTTPHEADER      => array_filter([
            isset($_SERVER['HTTP_RANGE']) ? 'Range: ' . $_SERVER['HTTP_RANGE'] : null,
            // The sign-in goes to the host it was sent for, never to another one
            isset($_SERVER['HTTP_AUTHORIZATION']) && strtolower((string) parse_url($url, PHP_URL_HOST)) === strtolower($host)
                ? 'Authorization: ' . $_SERVER['HTTP_AUTHORIZATION']
                : null,
            'Accept: */*',
        ]),
        CURLOPT_HEADERFUNCTION  => function ($_ch, string $headerLine) use (&$status, &$headers, &$location) {
            $trim = trim($headerLine);
            if (preg_match('#^HTTP/[\d.]+\s+(\d+)#i', $trim, $m)) {
                // A new answer: its own headers only
                $status = (int) $m[1];
                $headers = [];
                $location = null;
                return strlen($headerLine);
            }
            $colon = strpos($trim, ':');
            if ($colon === false) {
                return strlen($headerLine);
            }
            $name = strtolower(substr($trim, 0, $colon));
            if ($name === 'location') {
                $location = trim(substr($trim, $colon + 1));
            }
            if (!in_array($name, NOT_PASSED_ON, true)) {
                $headers[] = $trim;
            }
            return strlen($headerLine);
        },
        CURLOPT_WRITEFUNCTION   => function ($_ch, string $chunk) use (&$written, &$sent, $isRedirect, $sendHead) {
            $len = strlen($chunk);
            if ($isRedirect()) {
                return $len; // a redirect's own body is dropped
            }
            if (!$sent) {
                $sendHead();
            }
            if ($written + $len > MAX_RESPONSE_BYTES) {
                return 0;
            }
            $written += $len;
            echo $chunk;
            @flush();
            return $len;
        },
    ]);

    curl_exec($ch);
    $err = curl_error($ch);
    curl_close($ch);

    if ($isRedirect()) {
        if ($hop >= MAX_REDIRECTS) {
            fail(502, 'Bad Gateway: more than ' . MAX_REDIRECTS . ' redirects');
            break;
        }
        $next = redirectTarget($url, $location);
        if ($next === null || !mayFollow($next, $hosts)) {
            $to = $next !== null ? (string) parse_url($next, PHP_URL_HOST) : $location;
            fail(502, 'Bad Gateway: redirect to a host not on the proxy list: ' . htmlspecialchars($to, ENT_QUOTES, 'UTF-8'));
            break;
        }
        $url = $next;
        continue;
    }
    if ($status === 0) {
        fail(502, 'Bad Gateway: ' . ($err !== '' ? $err : 'no response from upstream'));
    } elseif (!$sent) {
        $sendHead(); // an answer without a body (HEAD, empty)
    }
    break;
}

<?php
/**
 * publish-spinoff.php — Save a spin-off HTML file to the server
 *
 * POST <app>/api/publish-spinoff.php
 * Body: JSON { path: "programs/HMS/My_Spinoff.html", html: "<html>...", replace?: true }
 * Returns: JSON { ok: true, url: "<app>/programs/HMS/My_Spinoff.html" }
 * where <app> is the URL path this endpoint is served under (e.g. /prism).
 * An existing file is replaced only with replace: true; otherwise
 * 409 { ok: false, exists: true }.
 *
 * Security:
 * - Only allows writing under PRISM_ROOT/programs/
 * - Sanitizes path to prevent directory traversal
 * - Only .html extension allowed
 * - Creates subdirectories as needed
 */

header('Content-Type: application/json');

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['ok' => false, 'error' => 'POST only']);
    exit;
}

$input = json_decode(file_get_contents('php://input'), true);
if (!$input || empty($input['path']) || empty($input['html'])) {
    http_response_code(400);
    echo json_encode(['ok' => false, 'error' => 'Missing path or html']);
    exit;
}

$requestedPath = $input['path'];

// Security: normalize and validate path
$requestedPath = str_replace('\\', '/', $requestedPath);
$requestedPath = preg_replace('#/+#', '/', $requestedPath);

// Must start with programs/
if (strpos($requestedPath, 'programs/') !== 0) {
    http_response_code(403);
    echo json_encode(['ok' => false, 'error' => 'Path must start with programs/']);
    exit;
}

// No directory traversal
if (strpos($requestedPath, '..') !== false) {
    http_response_code(403);
    echo json_encode(['ok' => false, 'error' => 'Invalid path']);
    exit;
}

// Must end with .html
if (substr($requestedPath, -5) !== '.html') {
    http_response_code(400);
    echo json_encode(['ok' => false, 'error' => 'Path must end with .html']);
    exit;
}

// Resolve to filesystem
$prismRoot = realpath(__DIR__ . '/..');
$fullPath = $prismRoot . '/' . $requestedPath;

// Create parent directory if needed
$dir = dirname($fullPath);
if (!is_dir($dir)) {
    if (!mkdir($dir, 0755, true)) {
        http_response_code(500);
        echo json_encode(['ok' => false, 'error' => 'Cannot create directory']);
        exit;
    }
}

// Never replace a page unless asked to
if (file_exists($fullPath) && empty($input['replace'])) {
    http_response_code(409);
    echo json_encode(['ok' => false, 'exists' => true, 'path' => $requestedPath, 'error' => 'File exists']);
    exit;
}

// Write the file
if (file_put_contents($fullPath, $input['html']) === false) {
    http_response_code(500);
    echo json_encode(['ok' => false, 'error' => 'Cannot write file']);
    exit;
}

// URL path of the app root: this script lives at <app>/api/publish-spinoff.php
$appBase = rtrim(str_replace('\\', '/', dirname(dirname($_SERVER['SCRIPT_NAME']))), '/') . '/';
$url = $appBase . $requestedPath;
echo json_encode(['ok' => true, 'url' => $url, 'path' => $requestedPath]);

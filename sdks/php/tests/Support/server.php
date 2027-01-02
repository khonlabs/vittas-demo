<?php

/*
 * Stands for the receiver of Vittas, and for another service that the app calls.
 * Keeps what it gets in the folder RECEIVED, one file for each request.
 */

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$folder = getenv('RECEIVED');

if (str_starts_with($path, '/v1/')) {
    $status = (int) (@file_get_contents("{$folder}/status") ?: 200);
    $body = file_get_contents('php://input');
    // One process can get two requests and answers them one after the other, so only one kind of data waits.
    // The time of two would add up to more than the SDK waits for an answer.
    if ($path === '/v1/traces') {
        usleep(1_000 * (int) @file_get_contents("{$folder}/delay"));
    }
    $body = ($_SERVER['HTTP_CONTENT_ENCODING'] ?? '') === 'gzip' ? gzdecode($body) : $body;
    // Several processes receive at the same time
    $file = sprintf('%s/%s-%s-%s', $folder, basename($path), hrtime(true), getmypid());
    file_put_contents("{$file}.part", json_encode([
        'key' => $_SERVER['HTTP_X_VITTAS_KEY'] ?? null,
        'status' => $status,
        'size' => strlen($body),
        'body' => json_decode($body, true),
    ]));
    rename("{$file}.part", "{$file}.json");
    http_response_code($status);
    header('Content-Type: application/json');
    exit('{}');
}

if (preg_match('~^/status/(\d+)$~', $path, $found) === 1) {
    http_response_code((int) $found[1]);
    exit('{"secret":"the body of the answer"}');
}

header('Content-Type: application/json');
echo json_encode(['path' => $path, 'traceparent' => $_SERVER['HTTP_TRACEPARENT'] ?? null]);

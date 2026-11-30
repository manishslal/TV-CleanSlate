#!/usr/bin/env python3
"""Prove that a TV's debug port is closed, after debugging has been switched off on the TV.

Usage: adb-closed.py <tv-ip> [port]    port 5555 (network ADB) by default; 26101 is a Samsung's sdb

Exit 0: the TV refused the connection, so the port is closed.
Exit 1: something accepted the connection: the port is still open.
Exit 2: no answer (timeout, unreachable, bad address): it could not be checked. A TV that is off or
        asleep proves nothing, so this is never counted as closed.
"""
import socket
import sys

TIMEOUT = 3.0


def check(host, port, timeout=TIMEOUT):
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return 1
    except ConnectionRefusedError:
        return 0
    except OSError:
        return 2


def main(argv):
    if len(argv) not in (2, 3):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    host = argv[1]
    try:
        port = int(argv[2]) if len(argv) == 3 else 5555
    except ValueError:
        port = 0
    if not 0 < port < 65536:
        print(f"not a port: {argv[2]}", file=sys.stderr)
        return 2
    result = check(host, port)
    print({0: f"{host}:{port} is closed: the TV refused the connection.",
           1: f"{host}:{port} is OPEN: switch debugging off on the TV and check again.",
           2: f"{host}:{port} did not answer, so it could not be checked (is the TV on and on this network?)."}[result])
    return result


if __name__ == '__main__':
    sys.exit(main(sys.argv))

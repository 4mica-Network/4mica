"""Shared constants for 4mica x402 integration."""

from __future__ import annotations

from typing import Dict, List

# The hosted networks running the 2.0 protocol: Base Sepolia, Ethereum Sepolia,
# Base mainnet and Ethereum mainnet. Another network still works when its
# scheme is registered explicitly.
SUPPORTED_NETWORKS: List[str] = ["eip155:84532", "eip155:11155111", "eip155:8453", "eip155:1"]

DEFAULT_RPC_URLS: Dict[str, str] = {
    "eip155:1": "https://ethereum.api.4mica.io",
    "eip155:11155111": "https://ethereum.sepolia.api.4mica.io",
    "eip155:84532": "https://base.sepolia.api.4mica.io",
    "eip155:8453": "https://base.api.4mica.io",
}


class UnsupportedNetworkError(ValueError):
    """Raised when 4mica has no core, or no stablecoin, for a network."""

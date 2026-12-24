# Agent Note: Optional MetaHuman services

Status: implemented

English | [中文](2026-12-23-optional-metahuman-services.zh.md)

## Problem

A stock MetaHuman can have enough data for a preview and still lack the textures and rig needed for a playable character. The same character tool serves local and connected agents. Neither caller can decide for the owner whether a character may be sent to Epic Games.

## Decision

[Game engines](../../../../packages/gamedev/game-engines/README.md) owns a profile preference that defaults to off. Settings runs Epic sign-in in a temporary empty Unreal project so an agent and project code have no access to the interactive login. The helper reports success without returning an account identifier or credential. The character tool checks permission again when the editor queue reaches the request. Only stock presets qualify for [Epic preparation](../../../../packages/gamedev/unreal/README.md).

## Alternatives considered

**Sign in during installation.** Installing Unreal indicates an engine choice. It gives no permission to send face geometry to Epic, and many games never use a human character.

**Let the first character request open the portal.** A connected agent could trigger a browser on the owner's computer, and an unattended tool could wait for a response until it timed out.

## Consequences

The owner can skip the offer or turn it off for future characters. Project editors cannot open the portal to renew an expired session. When a request fails before assembly and its draft is safely discarded, automatic creation can still use MakeHuman. Requiring a specific preset or creator preserves that choice.

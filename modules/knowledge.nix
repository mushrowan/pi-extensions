# home-manager module for knowledge extension
# generates ~/.pi/agent/knowledge/*.md from nix config
{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.programs.pi.knowledge;
in {
  options.programs.pi.knowledge = {
    enable = lib.mkEnableOption "knowledge extension";

    package = lib.mkOption {
      type = lib.types.package;
      description = "knowledge extension package";
    };

    profiles = lib.mkOption {
      type = lib.types.attrsOf lib.types.lines;
      default = {};
      description = "knowledge profiles as name -> markdown content";
      example = lib.literalExpression ''
        {
          nix = '''
            # nix
            - prefer flake inputs + follows over overlays
            - use flake-parts for multi-system support
            - git add new files before building
          ''';
          rust = '''
            # rust
            - prefer Result over unwrap/expect in library code
            - use thiserror for library errors, anyhow for applications
          ''';
        }
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    programs.pi.extensionPackages = [cfg.package];

    home.file = lib.mapAttrs' (name: content:
      lib.nameValuePair ".pi/agent/knowledge/${name}.md" {
        text = content;
      })
    cfg.profiles;
  };
}

# home-manager module for notify extension
# generates ~/.pi/agent/notify.json and adds the extension package
{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.programs.pi.notify;
  jsonFormat = pkgs.formats.json {};
in {
  options.programs.pi.notify = {
    enable = lib.mkEnableOption "notify extension (desktop notifications and sounds)";

    package = lib.mkOption {
      type = lib.types.package;
      description = "notify extension package";
    };

    enableNotifications = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "send desktop notifications via notify-send";
    };

    enableSound = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "play sounds via pw-play";
    };

    sounds = {
      agentEnd = lib.mkOption {
        type = lib.types.nullOr lib.types.path;
        default = null;
        description = "sound to play when agent finishes (waiting for input)";
        example = lib.literalExpression ''
          "''${pkgs.yaru-theme}/share/sounds/Yaru/stereo/complete.oga"
        '';
      };

      error = lib.mkOption {
        type = lib.types.nullOr lib.types.path;
        default = null;
        description = "sound to play on tool errors";
        example = lib.literalExpression ''
          "''${pkgs.yaru-theme}/share/sounds/Yaru/stereo/dialog-error.oga"
        '';
      };

      question = lib.mkOption {
        type = lib.types.nullOr lib.types.path;
        default = null;
        description = "sound to play when agent asks a question";
        example = lib.literalExpression ''
          "''${pkgs.yaru-theme}/share/sounds/Yaru/stereo/dialog-question.oga"
        '';
      };
    };
  };

  config = lib.mkIf cfg.enable {
    programs.pi.extensionPackages = [cfg.package];

    home.file.".pi/agent/notify.json" = {
      source = jsonFormat.generate "notify.json" {
        notify = cfg.enableNotifications;
        sound = cfg.enableSound;
        sounds = lib.filterAttrs (_: v: v != null) {
          agent_end = cfg.sounds.agentEnd;
          error = cfg.sounds.error;
          question = cfg.sounds.question;
        };
      };
    };
  };
}

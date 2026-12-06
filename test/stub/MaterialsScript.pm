package MaterialsScript;
# 仅用于离线语法检查的桩模块：让 `perl -c` 能在没有 Materials Studio 进程时
# 通过 `use MaterialsScript qw(:all)`，真实 API 由 MS 在运行时提供。
use strict;
use warnings;
use Exporter 'import';

our (%Documents, @EXPORT, %EXPORT_TAGS);
our @EXPORT_OK = qw(Modules Settings Point Fraction Documents %Documents);
%EXPORT_TAGS = (all => [@EXPORT_OK]);

sub Modules  { die "stub: Modules not available offline\n" }
sub Settings { return { @_ } }
sub Point    { return { X => $_[0], Y => $_[1], Z => $_[2] } }
sub Fraction { return bless { n => $_[0], d => $_[1] }, 'MaterialsScript::Fraction' }

1;

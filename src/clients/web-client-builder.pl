#!/usr/bin/perl

use strict;

# Sourcing for environment variables does not work in Perl, so a wrapper
# web-client-build.sh must be used to set the environment.
# doesn't work -> `source ./setenv`;

my $DIST_PARENT_DIR = shift;
my $IS_DEVELOPMENT = shift;

if (! "$DIST_PARENT_DIR" || ! -d "$DIST_PARENT_DIR/dist/") {
  print "Usage: builder.pl DIST_PARENT_DIR [IS_DEVELOPMENT]";
  print "ERROR: Not a directory: $DIST_PARENT_DIR/dist";
  exit 1;
}

if ("$DIST_PARENT_DIR" =~ /^\./) {
  $DIST_PARENT_DIR=`pwd` . "/./$DIST_PARENT_DIR";
}

{ my $path = $0; $path =~ s/\/[^\/]+$//; chdir("$path/../.."); }
my $xulsword = `pwd`; chomp $xulsword;
`rm -rf "$DIST_PARENT_DIR/dist/"*`;
`rm -rf "$xulsword/build/webapp/dist/"*`;
# Server directories must be created individually now and permissions set.
`mkdir -p "$DIST_PARENT_DIR/dist/library"`;
`mkdir -p "$DIST_PARENT_DIR/dist/webapp"`;
`mkdir -p "$DIST_PARENT_DIR/dist/widgets"`;
`chmod 775 "$DIST_PARENT_DIR/dist/*"`;

if ("$IS_DEVELOPMENT" eq "1") {
  open(YARN, "yarn webpack --env development --env webapp --env widgets --env library |");
} else {
  open(YARN, "yarn webpack --env production --env webapp --env widgets --env library |");
}
while (<YARN>) { print $_;}
close(YARN);

if ("$?" eq "0") {
  my $dist = "$DIST_PARENT_DIR/dist";

  # Copy dist
  my $cmd = "cp -r $xulsword/build/webapp/dist/* '$dist/'";
  print $cmd . "\n";
  `$cmd`;
  # Copy analytics TypeScript declarations to dist. TypeScript 6 refuses to
  # compile files named on the command line while tsconfig.json is present
  # unless --ignoreConfig is given. Without the config, tsc reports type
  # errors in imported modules but still emits the declarations, so its exit
  # status is not checked; only the existence of analytics.d.ts is. The
  # declarations go to a temporary directory so they don't litter src.
  my $dtsdir = "$xulsword/build/webapp/analytics-dts";
  `rm -rf "$dtsdir"`;
  my $cmd = "yarn tsc --ignoreConfig --lib es2017,dom --declaration --emitDeclarationOnly --rootDir '$xulsword/src' --outDir '$dtsdir' $xulsword/src/clients/analytics.ts";
  print $cmd . "\n";
  `$cmd`;
  if (! -e "$dtsdir/clients/analytics.d.ts") {
    die "ERROR: analytics.d.ts was not generated.\n";
  }
  my $cmd = "cp '$dtsdir/clients/analytics.d.ts' '$dist/library'";
  print $cmd . "\n";
  `$cmd`;
  `rm -rf "$dtsdir"`;
  # Copy bibleBrowserParent.js to dist
  my $cmd = "cp $xulsword/src/clients/webapp/bibleBrowserParent.js '$dist/webapp'";
  print $cmd . "\n";
  `$cmd`;
  # Copy head.css to dist
  my $cmd = "cp $xulsword/src/clients/webapp/head.css '$dist/webapp'";
  print $cmd . "\n";
  `$cmd`;
  # Run css-has-pseudo on head.css (and everything else).
  my $cmd = "node '$DIST_PARENT_DIR/../../../../utils/compileCSS.mjs'";
  print $cmd . "\n";
  `$cmd`;
} else {
  die "ERROR: react build failed.\n";
}

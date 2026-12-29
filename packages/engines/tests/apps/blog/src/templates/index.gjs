import { hash } from '@ember/helper';
import { LinkTo } from '@ember/routing';

<template>
  <h2>Posts, {{@controller.sort}} first</h2>
  <LinkTo @route="index" @query={{hash sort="old"}}>Old first</LinkTo>
</template>

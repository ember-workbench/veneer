import { hash } from '@ember/helper';
import { LinkTo } from '@ember/routing';
import { LinkToExternal } from '@veneer-ts/engines';
import Leave from '../components/leave.gjs';
import Person from '../components/person.gjs';

<template>
  <h1>Blog</h1>
  <Person />
  <nav aria-label="Blog">
    <LinkTo @route="index">All posts</LinkTo>
    <LinkTo @route="post" @model="1">Post 1</LinkTo>
    <LinkTo @route="comments">Comments</LinkTo>
    <LinkToExternal @route="home">Your account</LinkToExternal>
    <LinkToExternal @route="item" @model="42" @query={{hash tab="details"}}>Item 42</LinkToExternal>
    <LinkToExternal @route="cart">Your cart</LinkToExternal>
  </nav>
  <Leave />
  {{outlet}}
</template>
